import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createJobStore } from '../server/jobs.mjs';
import { createActions } from '../server/actions.mjs';
import { createPerfService } from '../server/perf/index.mjs';
import { createTools, pickDevice, maskSecrets, compareSummaries, HIDDEN } from '../server/mcp/tools.mjs';
import { TOOLS } from '../server/mcp/catalog.mjs';

const APP_ID = '1:528923424982:android:46195f809d709f94';
const ZIP = Buffer.from('504b030414000000', 'hex');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Fake adb: `devices -l` lists `devices`; setprop/getprop share one property unless `mismatch` is set. */
function fakeAdb(state) {
  return async (file, args) => {
    state.calls.push(args);
    if (args[0] === 'devices') return { code: 0, output: 'List of devices attached\n' + state.devices.map(([serial, status, model]) => `${serial}\t${status} usb:1 model:${model}`).join('\n') + '\n' };
    if (args.includes('setprop')) { state.prop = state.mismatch ? 'something.else' : args.at(-1); return { code: 0, output: '' }; }
    if (args.includes('getprop')) return { code: 0, output: state.prop + '\n' };
    return { code: 0, output: 'uploaded\n' };
  };
}

async function setup(t, { devices = [['emulator-5554', 'device', 'Pixel_7']], settings = {} } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'devkit-mcp-tools-'));
  const perfDir = path.join(dir, 'perf'); await mkdir(perfDir);
  const state = { calls: [], devices, prop: '.none.', mismatch: false };
  const jobs = await createJobStore({ file: path.join(dir, 'history.json') });
  const getSettings = () => ({ appId: APP_ID, perf: { intervalMs: 500 }, ...settings });
  const firebase = path.join(dir, 'firebase.js'); await writeFile(firebase, '//');
  const actions = createActions({ jobs, getSettings, dataDir: dir, run: fakeAdb(state), findTools: async () => ({ adb: 'adb', firebase, sdkRoot: '' }), java: async () => ({ ready: true, env: process.env, message: 'ok' }) });
  const perf = await createPerfService({ dataDir: perfDir, getSettings, env: { DEVKIT_PERF_MOCK: '1' } });
  t.after(async () => { await perf.stop('TEST'); await jobs.settle(); await rm(dir, { recursive: true, force: true }); });
  const { handlers, resources } = createTools({ actions, jobs, perf, getSettings, appVersion: '1.2.3' });
  return { dir, state, jobs, perf, handlers, resources };
}

test('every catalog tool has a handler and vice versa', async t => {
  const { handlers } = await setup(t);
  assert.deepEqual(Object.keys(handlers).sort(), TOOLS.map(tool => tool.name).sort());
});

test('pickDevice: 0, 1 and 2 connected devices', () => {
  assert.throws(() => pickDevice(undefined, []), /Không có thiết bị nào sẵn sàng/);
  assert.throws(() => pickDevice(undefined, [{ id: 'a', state: 'unauthorized', ready: false }]), /a \[unauthorized\]/);
  assert.equal(pickDevice(undefined, [{ id: 'a', ready: true }, { id: 'b', state: 'offline', ready: false }]), 'a');
  assert.throws(() => pickDevice(undefined, [{ id: 'a', model: 'Pixel', ready: true }, { id: 'b', model: 'Galaxy', ready: true }]), error => /Có 2 thiết bị/.test(error.message) && /- a \(Pixel\)/.test(error.message) && /- b \(Galaxy\)/.test(error.message));
  assert.equal(pickDevice('b', []), 'b');
  assert.throws(() => pickDevice('a;rm', []), /không hợp lệ/);
});

test('devkit_status reports tools, devices (also unauthorized) and running work', async t => {
  const { handlers } = await setup(t, { devices: [['emulator-5554', 'device', 'Pixel_7'], ['R58N', 'unauthorized', 'R58N']] });
  const status = await handlers.devkit_status({});
  assert.equal(status.devkit, '1.2.3');
  assert.equal(status.tools.adb, 'adb');
  assert.deepEqual(status.androidDevices.map(item => [item.serial, item.state]), [['emulator-5554', 'device'], ['R58N', 'unauthorized']]);
  assert.equal(status.runningJob, null);
  assert.equal(status.perfRecording, null);
});

test('DebugView: set waits for getprop, clear, get; mismatch and bad package fail without a job', async t => {
  const { handlers, state, jobs } = await setup(t);
  const set = await handlers.debugview_set({ package: 'com.amanotes.pamadancingroad' });
  assert.deepEqual({ ...set, job_id: undefined }, { job_id: undefined, device: 'emulator-5554', package: 'com.amanotes.pamadancingroad', confirmed: true });
  assert.equal(jobs.get(set.job_id).origin, 'mcp');
  assert.equal(jobs.get(set.job_id).status, 'success');
  assert.deepEqual(await handlers.debugview_get({}), { device: 'emulator-5554', package: 'com.amanotes.pamadancingroad', enabled: true });
  await handlers.debugview_clear({});
  assert.equal((await handlers.debugview_get({})).enabled, false);
  state.mismatch = true;
  await assert.rejects(handlers.debugview_set({ package: 'com.a.b' }), /Không xác nhận được thuộc tính debug trên thiết bị\./);
  const count = jobs.list.length;
  await assert.rejects(handlers.debugview_set({ package: 'abc; rm -rf /' }), /Package name không hợp lệ/);
  assert.equal(jobs.list.length, count, 'no job for invalid input');
  assert.ok(!state.calls.some(args => args.includes('abc; rm -rf /')), 'no adb call with the bad package');
});

test('DebugView with two devices asks which one', async t => {
  const { handlers } = await setup(t, { devices: [['a1', 'device', 'Pixel'], ['b2', 'device', 'Galaxy']] });
  await assert.rejects(handlers.debugview_get({}), /Có 2 thiết bị Android/);
  assert.equal((await handlers.debugview_get({ device: 'b2' })).device, 'b2');
});

test('symbols_upload validates the path, runs in the background and keeps the user file', async t => {
  const { handlers, dir, jobs } = await setup(t);
  const file = path.join(dir, 'symbols.zip'); await writeFile(file, ZIP);
  await mkdir(path.join(dir, 'folder.zip'));
  await writeFile(path.join(dir, 'notes.txt'), 'x');
  await writeFile(path.join(dir, 'fake.zip'), 'not a zip');
  for (const [zip, message] of [['symbols.zip', /tuyệt đối/], [path.join(dir, 'missing.zip'), /Không tìm thấy file/], [path.join(dir, 'folder.zip'), /không phải thư mục/], [path.join(dir, 'notes.txt'), /\.zip/], [path.join(dir, 'fake.zip'), /ZIP/]]) await assert.rejects(handlers.symbols_upload({ zip_path: zip }), message, zip);
  await assert.rejects(handlers.symbols_upload({ zip_path: file, app_id: 'bad' }), /App ID/);
  assert.equal(jobs.list.length, 0, 'invalid input creates no job');
  const started = await handlers.symbols_upload({ zip_path: file });
  assert.equal(started.appId, APP_ID, 'falls back to the App ID in Settings');
  assert.equal(started.status, 'running');
  const done = await jobs.completion(started.job_id);
  assert.equal(done.status, 'success');
  assert.equal(done.origin, 'mcp');
  assert.deepEqual(await readFile(file), ZIP, 'user file untouched');
});

test('a running job blocks new jobs and names its job_id', async t => {
  const { handlers, jobs } = await setup(t);
  let release; const busy = jobs.start('debug', 'Đang chạy', 'x', () => new Promise(resolve => { release = resolve; }));
  await assert.rejects(handlers.debugview_set({ package: 'com.a.b' }), error => error.code === 'JOB_RUNNING' && error.jobId === busy.id && /Một lệnh đang chạy/.test(error.message));
  assert.equal((await handlers.devkit_status({})).runningJob.id, busy.id);
  release({ code: 0 }); await jobs.completion(busy.id);
});

test('jobs_list without logs, job_get tails long logs', async t => {
  const { handlers, jobs } = await setup(t);
  const job = jobs.start('debug', 'Nhiều log', 'x', async log => { for (let line = 1; line <= 5000; line++) log(`dòng ${line}\n`); return { code: 0 }; });
  await jobs.completion(job.id);
  const list = await handlers.jobs_list({});
  assert.equal(list.jobs[0].id, job.id);
  assert.equal('output' in list.jobs[0], false);
  assert.equal(list.jobs[0].origin, 'ui');
  const detail = await handlers.job_get({ job_id: job.id });
  assert.equal(detail.log.split('\n').length, 100);
  assert.equal(detail.log.split('\n').at(-1), 'dòng 5000');
  assert.equal(detail.truncated, true);
  assert.equal((await handlers.job_get({ job_id: job.id, tail_lines: 1000 })).log.split('\n').length, 1000);
  await assert.rejects(handlers.job_get({ job_id: 'nope' }), /Không tìm thấy job/);
});

test('perf via MCP: list apps, start, marker, live (no raw samples), stop; second start keeps the first session', async t => {
  const { handlers, perf } = await setup(t);
  assert.ok((await handlers.perf_list_apps({ platform: 'mock' })).apps.some(app => app.bundleId === 'com.amanotes.pamadancingroad'));
  await assert.rejects(handlers.perf_start({ platform: 'windows', bundle: 'com.a.b' }), /Nền tảng không hợp lệ/);
  await assert.rejects(handlers.perf_start({ platform: 'mock', bundle: '-rf' }), /Bundle ID/);
  await assert.rejects(handlers.perf_start({ platform: 'mock', bundle: 'com.example.other' }), { code: 'APP_NOT_RUNNING' });
  const started = await handlers.perf_start({ platform: 'mock', bundle: 'com.amanotes.pamadancingroad', note: 'MCP' });
  assert.equal(started.session.origin, 'mcp');
  assert.equal(started.session.deviceId, undefined);
  await assert.rejects(handlers.perf_start({ platform: 'mock', bundle: 'com.amanotes.pamadancingroad' }), { code: 'SESSION_RUNNING' });
  assert.ok(perf.sessions.isRecording(started.session.id), 'the first session keeps recording');
  await wait(1300);
  assert.equal((await handlers.perf_marker({ label: 'Start Gameplay' })).label, 'Start Gameplay');
  await wait(400);
  const live = await handlers.perf_live({});
  assert.equal(live.active, true);
  assert.equal(live.session.origin, 'mcp');
  assert.ok(Number.isFinite(live.metrics['process.cpu'].latest));
  assert.ok(Number.isFinite(live.metrics['process.cpu'].avg10s));
  assert.deepEqual(live.markers.map(item => item.label), ['Start Gameplay']);
  assert.ok(!JSON.stringify(live).includes('"samples"'), 'no raw samples');
  await assert.rejects(handlers.perf_summary({ session_id: started.session.id }), /perf_live/);
  const stopped = await handlers.perf_stop({});
  assert.equal(stopped.session.status, 'completed');
  assert.ok(stopped.summary['process.cpu'].validCount >= 2);
  assert.equal((await perf.storage.readMeta(started.session.id)).origin, 'mcp');
  await assert.rejects(handlers.perf_stop({}), { code: 'NO_SESSION' });
  assert.equal((await handlers.perf_live({})).active, false);
});

test('perf_start on a device that is not ready returns the code and how-to', async t => {
  const { handlers, perf } = await setup(t);
  perf.adapters.mock.checkDevice = async () => ({ ready: false, code: 'DEVELOPER_MODE_REQUIRED', message: 'Chưa bật Developer Mode.', conditions: [{ key: 'developer-mode', label: 'Chế độ nhà phát triển', status: 'fail', code: 'DEVELOPER_MODE_REQUIRED', message: 'Đang tắt.', help: { summary: 'Bật trong Cài đặt', commands: ['pymobiledevice3 amfi reveal-developer-mode'] } }] });
  await assert.rejects(handlers.perf_start({ platform: 'mock', bundle: 'com.amanotes.pamadancingroad' }), error => error.code === 'DEVELOPER_MODE_REQUIRED' && /amfi reveal-developer-mode/.test(error.help));
  assert.equal(perf.sessions.busy, false);
});

test('perf_sessions, perf_summary and perf_compare return summaries only', async t => {
  const { handlers, resources } = await setup(t);
  const ids = [];
  for (const note of ['A', 'B']) {
    const started = await handlers.perf_start({ platform: 'mock', bundle: 'com.amanotes.pamadancingroad', note });
    await wait(1200);
    if (note === 'A') await handlers.perf_marker({ label: 'Load Scene' });
    await handlers.perf_stop({}); ids.push(started.session.id);
  }
  const sessions = await handlers.perf_sessions({});
  assert.equal(sessions.total, 2);
  assert.deepEqual(sessions.sessions.map(item => item.note).sort(), ['A', 'B']);
  const summary = await handlers.perf_summary({ session_id: ids[0] });
  assert.deepEqual(Object.keys(summary).sort(), ['insights', 'markers', 'session', 'summary']);
  assert.deepEqual(summary.markers.map(item => item.label), ['Load Scene']);
  for (const key of ['min', 'mean', 'median', 'p95', 'max', 'coverage']) assert.ok(key in summary.summary['process.cpu'], key);
  assert.ok(!JSON.stringify(summary).includes('"samples"'));
  const compared = await handlers.perf_compare({ session_a: ids[0], session_b: ids[1] });
  const cpu = compared.metrics['process.cpu'];
  // delta is rounded from the raw means, so it may differ from (rounded b − rounded a) by one rounding step.
  assert.ok(Math.abs(cpu.mean.delta - (cpu.mean.b - cpu.mean.a)) <= 0.0101, JSON.stringify(cpu.mean));
  assert.deepEqual(compared.warnings, []);
  await assert.rejects(handlers.perf_summary({ session_id: '00000000-0000-4000-8000-000000000000' }), { code: 'SESSION_NOT_FOUND' });
  const resource = await resources.read(`devkit://perf/session/${ids[0]}`);
  assert.equal(resource.mimeType, 'application/json');
  assert.deepEqual(JSON.parse(resource.text), summary);
  assert.equal((await resources.list()).filter(item => item.uri.startsWith('devkit://perf/session/')).length, 2);
});

test('compareSummaries: delta, percent, metrics on one side only, cross-platform warning', () => {
  const metric = (mean, p95, max) => ({ unit: 'percent', mean, p95, max, validCount: 10 });
  const result = compareSummaries(
    { id: 'a', platform: 'ios', bundleId: 'com.a.b', summary: { 'process.cpu': metric(40, 60, 80), 'display.fps': metric(58, 60, 60), 'gpu.utilization': { unit: 'percent', unavailable: 'Không hỗ trợ' } } },
    { id: 'b', platform: 'android', bundleId: 'com.a.b', summary: { 'process.cpu': metric(50, 66, 80), 'surface.fps': metric(55, 60, 60) } });
  assert.deepEqual(result.metrics['process.cpu'], { unit: 'percent', mean: { a: 40, b: 50, delta: 10, deltaPercent: 25 }, p95: { a: 60, b: 66, delta: 6, deltaPercent: 10 }, max: { a: 80, b: 80, delta: 0, deltaPercent: 0 } });
  assert.deepEqual(result.onlyInA, ['display.fps']);
  assert.deepEqual(result.onlyInB, ['surface.fps']);
  assert.match(result.warnings[0], /khác nền tảng/);
});

test('config_read hides secrets, fully masks codex auth, never returns unparsable content', async t => {
  const { handlers, dir } = await setup(t);
  const claude = path.join(dir, 'claude'), codex = path.join(dir, 'codex');
  await mkdir(claude); await mkdir(codex);
  const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME };
  process.env.CLAUDE_CONFIG_DIR = claude; process.env.CODEX_HOME = codex;
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  await writeFile(path.join(claude, '.claude.json'), JSON.stringify({ primaryApiKey: 'sk-ant-123', theme: 'dark', mcpServers: { x: { command: 'node', args: ['--token', 'ghp_abcdef'], headers: { Authorization: 'Bearer abc' }, env: { OPENAI_API_KEY: 'sk-1' } } }, numStartups: 3 }));
  await writeFile(path.join(codex, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: null, tokens: { id_token: 'a', account_id: 'b' }, last_refresh: '2026-01-01' }));
  await writeFile(path.join(codex, 'config.toml'), 'model = "gpt"\n[mcp_servers.devkit]\ncommand = "node"\nenv = { SECRET_VALUE = "x" }\n');
  await writeFile(path.join(claude, 'settings.json'), '{ broken');
  const json = await handlers.config_read({ id: 'claude-json' });
  assert.equal(json.content.primaryApiKey, HIDDEN);
  assert.equal(json.content.theme, 'dark');
  assert.equal(json.content.numStartups, 3);
  assert.deepEqual(json.content.mcpServers.x.args, ['--token', HIDDEN]);
  assert.equal(json.content.mcpServers.x.headers.Authorization, HIDDEN);
  assert.equal(json.content.mcpServers.x.env.OPENAI_API_KEY, HIDDEN);
  const auth = await handlers.config_read({ id: 'codex-auth' });
  assert.ok(!JSON.stringify(auth).includes('2026-01-01') && !JSON.stringify(auth).includes('"a"'), 'every value of auth.json is hidden');
  const toml = await handlers.config_read({ id: 'codex-config' });
  assert.equal(toml.content.model, 'gpt');
  assert.equal(toml.content.mcp_servers.devkit.env.SECRET_VALUE, HIDDEN);
  const broken = await handlers.config_read({ id: 'claude-settings' });
  assert.match(broken.error, /không hiển thị/);
  assert.ok(!JSON.stringify(broken).includes('broken'));
  await assert.rejects(handlers.config_read({ id: 'other' }), /File cấu hình không hợp lệ\./);
  await writeFile(path.join(claude, '.claude.json'), JSON.stringify({ projects: { big: 'x'.repeat(150000) }, theme: 'dark' }));
  const big = await handlers.config_read({ id: 'claude-json' });
  assert.equal(big.truncated, true);
  assert.equal(big.content.theme, 'dark');
  assert.match(big.content.projects, /đã lược bớt/);
});

test('maskSecrets keeps booleans and structure', () => {
  assert.deepEqual(maskSecrets({ autoUpdates: true, hasAuth: false, list: [1, 'Bearer x'] }), { autoUpdates: true, hasAuth: false, list: [1, HIDDEN] });
});

test('resources: list recent sessions and jobs, read a job log, reject unknown uri', async t => {
  const { resources, jobs } = await setup(t);
  const job = jobs.start('debug', 'Log', 'x', async log => { log('dòng 1\ndòng 2\n'); return { code: 0 }; });
  await jobs.completion(job.id);
  const list = await resources.list();
  assert.ok(list.some(item => item.uri === `devkit://jobs/${job.id}/log`));
  assert.deepEqual(await resources.read(`devkit://jobs/${job.id}/log`), { mimeType: 'text/plain', text: 'dòng 1\ndòng 2\n' });
  await assert.rejects(resources.read('devkit://other'), /Resource không tồn tại/);
  await assert.rejects(resources.read('devkit://jobs/none/log'), /Không tìm thấy job/);
});
