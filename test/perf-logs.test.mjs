import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseLogcatLine, parseSyslogLine, createLogcatFilter, createResumeGuard } from '../server/perf/logs.mjs';
import { createAndroidAdapter } from '../server/perf/android-adapter.mjs';
import { createIosAdapter } from '../server/perf/ios-adapter.mjs';
import { createPerfStorage } from '../server/perf/storage.mjs';
import { createPerfSessions } from '../server/perf/session.mjs';
import { createPerfService } from '../server/perf/index.mjs';
import { filterLogs, logsToText, logTime } from '../public/perf-tools.js';
import { perfError } from '../server/perf/errors.mjs';

const PKG = 'com.amanotes.pamadancingroad';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms = 8000) { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timed out'); await wait(20); } }
async function tempDir(t) { const dir = await mkdtemp(path.join(tmpdir(), 'devkit-perf-logs-')); t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 })); return dir; }

test('logcat epoch lines are parsed; banners are not', () => {
  assert.deepEqual(parseLogcatLine('        1766385600.123  18268 18300 E Unity   : NullReferenceException: x\r'), { epochMs: 1766385600123, pid: 18268, tid: 18300, level: 'E', tag: 'Unity', message: 'NullReferenceException: x' });
  assert.equal(parseLogcatLine('1766385600.123 1 2 I a:b     : hi: there').tag, 'a:b');
  assert.equal(parseLogcatLine('1766385600.123 1 2 I Unity   : ').message, '');
  assert.equal(parseLogcatLine('--------- beginning of main'), null);
});

test('logcat filter keeps the app, its ANR, kill and native crash, and nothing about other apps', () => {
  const keep = createLogcatFilter({ bundleId: PKG, pid: 500 });
  const feed = (pid, tag, message, level = 'I') => keep({ epochMs: 1000, pid, tid: pid, level, tag, message }).map(item => item.message);
  assert.deepEqual(feed(500, 'Unity', 'mine'), ['mine']);
  assert.deepEqual(feed(501, 'Unity', 'other'), []);
  assert.deepEqual(feed(1000, 'ActivityManager', `Killing ${PKG}.beta (pid 9)`), [], 'a longer package name is another app');
  assert.equal(feed(1000, 'ActivityManager', `Process ${PKG} (pid 500) has died`).length, 1);
  assert.deepEqual(feed(1000, 'ActivityManager', 'Reason: before ANR'), []);
  assert.equal(feed(1000, 'ActivityManager', `ANR in ${PKG} (${PKG}/.Main)`, 'E').length, 1);
  assert.equal(feed(1000, 'ActivityManager', 'Reason: Input dispatching timed out', 'E').length, 1);
  assert.equal(feed(300, 'Zygote', 'Process 500 exited due to signal 9 (Killed)').length, 1);
  assert.equal(feed(300, 'Zygote', 'Process 5001 exited cleanly').length, 0);
  assert.deepEqual(feed(900, 'DEBUG', '*** *** ***', 'F'), []);
  assert.deepEqual(feed(901, 'DEBUG', '*** *** ***', 'F'), []);
  assert.deepEqual(feed(900, 'DEBUG', `pid: 500, tid: 510, name: UnityMain  >>> ${PKG} <<<`, 'F').length, 2, 'the held first line comes too');
  assert.deepEqual(feed(901, 'DEBUG', 'pid: 77, tid: 77, name: x  >>> com.other <<<', 'F'), []);
  assert.equal(feed(900, 'DEBUG', '#00 pc 0000 libil2cpp.so', 'F').length, 1);
  assert.equal(feed(901, 'DEBUG', '#00 pc 0000 libother.so', 'F').length, 0);
});

test('resume guard drops replayed lines but keeps real repeats', () => {
  const guard = createResumeGuard();
  assert.deepEqual([guard.accept(1, 'a'), guard.accept(2, 'b'), guard.accept(2, 'b')], [true, true, true]);
  guard.resume();
  assert.deepEqual([guard.accept(1, 'a'), guard.accept(2, 'b'), guard.accept(2, 'b'), guard.accept(2, 'c'), guard.accept(3, 'd')], [false, false, false, true, true]);
});

test('syslog JSON lines are parsed for the measured PID only', () => {
  const raw = { pid: 24195, thread_id: 7, timestamp: '2026-12-22T10:00:00.250000', level: 'FAULT', image_name: '/x/UnityFramework', filename: '/x/Game', message: 'a\nb', label: null };
  assert.deepEqual(parseSyslogLine(JSON.stringify(raw), 24195), { epochMs: new Date(2026, 11, 22, 10, 0, 0, 250).getTime(), pid: 24195, tid: 7, level: 'F', tag: 'UnityFramework', message: 'a\nb' });
  assert.equal(parseSyslogLine(JSON.stringify(raw), 1), null);
  assert.equal(parseSyslogLine('Waiting…', 24195), null);
});

test('filter and text export', () => {
  const entries = [{ id: 1, elapsedMs: 1500, timestamp: 'T', level: 'I', tag: 'Unity', pid: 1, message: 'Tải xong' }, { id: 2, elapsedMs: 2000, timestamp: 'T', level: 'E', tag: 'Ads', pid: 1, message: 'boom' }];
  assert.deepEqual(filterLogs(entries, { level: 'W' }).map(item => item.id), [2]);
  assert.deepEqual(filterLogs(entries, { text: 'TẢI' }).map(item => item.id), [1]);
  const timestamp = new Date(2026, 11, 22, 14, 3, 5, 7).toISOString();
  assert.equal(logTime(timestamp), '14:03:05.007', 'wall-clock time, not time since the recording started');
  assert.equal(logsToText([{ ...entries[0], timestamp }]), '2026-12-22 14:03:05.007 1 I Unity: Tải xong\n');
});

test('Android adapter: phone clock is converted and the stream resumes after adb drops', { timeout: 20000 }, async t => {
  const dir = await tempDir(t), script = path.join(dir, 'fake-adb.mjs'), calls = path.join(dir, 'calls.txt');
  await writeFile(script, `
    import { appendFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    const phone = Date.now() / 1000 - 3600; // the phone is one hour behind
    if (args.includes('shell')) console.log(phone.toFixed(6));
    else {
      const since = args.at(-1); appendFileSync(${JSON.stringify(calls)}, args.slice(2).join(' ') + '\\n');
      console.log('--------- beginning of main');
      const again = process.env.SECOND || (await import('node:fs')).readFileSync(${JSON.stringify(calls)}, 'utf8').trim().split('\\n').length > 1;
      if (again) { console.log(since + ' 500 1 I Unity : first'); console.log((Number(since) + 1).toFixed(3) + ' 500 1 I Unity : second'); setInterval(() => {}, 1000); }
      else { console.log(phone.toFixed(3) + ' 500 1 I Unity : first'); setTimeout(() => { process.stderr.write('error: device offline'); process.exitCode = 1; }, 50); }
    }`);
  const adapter = createAndroidAdapter({ getSettings: () => ({}), tools: async () => ({ adb: 'adb' }), spawnAdb: (adb, args) => spawn(process.execPath, [script, ...args], { windowsHide: true }) });
  const logs = [], errors = []; let resumed = 0;
  const handle = adapter.startLogs({ deviceId: '0123456789ab', bundleId: PKG, pid: 500 }, { onLog: item => logs.push(item), onError: error => errors.push(error.code), onResume: () => resumed++ });
  t.after(() => handle.stop());
  await until(() => logs.length >= 2);
  assert.deepEqual(logs.map(item => item.message), ['first', 'second'], 'the replayed line is not reported twice');
  assert.ok(Math.abs(logs[0].at - Date.now()) < 10000, 'converted to computer time');
  assert.deepEqual(errors, ['DEVICE_DISCONNECTED']); assert.equal(resumed, 1);
  assert.match(await readFile(calls, 'utf8'), /^logcat -v threadtime -v epoch -T \d+\.\d{3}\n/);
});

test('iOS adapter: reads JSON syslog; an old pymobiledevice3 is reported once and not retried', { timeout: 20000 }, async t => {
  const dir = await tempDir(t), script = path.join(dir, 'fake-pmd3.mjs');
  await writeFile(script, `
    const args = process.argv.slice(2);
    if (args[0] === 'lockdown') console.log(JSON.stringify({ TimeIntervalSince1970: Date.now() / 1000 }));
    else if (process.env.OLD_PMD3) { process.stderr.write('No such option: --format'); process.exitCode = 2; }
    else {
      const d = new Date(), p = (n, w = 2) => String(n).padStart(w, '0');
      const local = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '.' + p(d.getMilliseconds(), 3) + '000';
      console.log(JSON.stringify({ pid: 24195, timestamp: local, level: 'ERROR', image_name: 'UnityFramework', message: args.join(' ') })); setInterval(() => {}, 1000);
    }`);
  const invocation = { file: process.execPath, prefixArgs: [script] };
  const adapter = createIosAdapter({ getSettings: () => ({}), check: async () => ({ ready: true, invocation, pmd3: 'fake', checks: [] }) });
  const target = { deviceId: '00008101-000A1B2C3D4E5F60', pid: 24195 };
  const logs = [], errors = [], sink = { onLog: item => logs.push(item), onError: error => errors.push(error.code), onResume() {} };
  const handle = adapter.startLogs(target, sink);
  await until(() => logs.length);
  await handle.stop();
  assert.equal(logs[0].message, 'syslog live --udid 00008101-000A1B2C3D4E5F60 --pid 24195 --format json');
  assert.ok(Math.abs(logs[0].at - Date.now()) < 10000);
  process.env.OLD_PMD3 = '1'; t.after(() => { delete process.env.OLD_PMD3; });
  const old = adapter.startLogs(target, sink);
  await until(() => errors.length); await wait(2500); await old.stop();
  assert.deepEqual(errors, ['TOOLS_OUTDATED']);
});

function setup(dir, options = {}) {
  const adapter = {
    id: 'fake', running: true, logStopped: 0, metricFail: false,
    async checkDevice() { return { ready: true, device: {}, capabilities: {} }; },
    async resolveProcess() { if (!adapter.running) throw perfError('APP_NOT_RUNNING', 'x'); return { pid: 1, name: 'Game' }; },
    startLogs(target, sink) { adapter.logs = sink; return { async stop() { adapter.logStopped++; } }; },
    async startStreams() { if (adapter.metricFail) throw perfError('TIMEOUT', 'x'); return { metrics: [], async stop() {} }; }
  };
  const storage = createPerfStorage(dir);
  const sessions = createPerfSessions({ storage, adapters: { ios: adapter }, timers: { setInterval: () => 0, clearInterval() {} }, ...options });
  const start = logs => sessions.start({ platform: 'ios', deviceId: 'device', bundleId: PKG, logs });
  const log = (message, extra = {}) => adapter.logs.onLog({ at: Date.now(), level: 'I', tag: 'Unity', pid: 1, message, ...extra });
  return { adapter, storage, sessions, start, log };
}

test('logs are off by default and only returned when asked for', async t => {
  const { adapter, sessions, start, log } = setup(await tempDir(t));
  await start(); assert.equal(adapter.logs, undefined); assert.equal((await sessions.stop()).logs, undefined);
  await start(true); log('one'); log('old', { at: Date.now() - 60000 }); log('two', { level: 'E' });
  assert.equal(sessions.snapshot().logs, undefined);
  const { logs } = sessions.snapshot(0, 0, 1);
  assert.deepEqual([logs.count, logs.errors, logs.items.map(item => item.message)], [2, 1, ['two']], 'lines older than the recording are skipped');
  adapter.logs.onError({ code: 'DEVICE_DISCONNECTED', message: 'x' });
  assert.equal(sessions.snapshot().events.at(-1).type, 'log.error');
  assert.equal(sessions.snapshot().active, true);
  await sessions.stop();
});

test('a crash report written after the app exits is saved, without stretching the session', async t => {
  const { adapter, storage, sessions, start, log } = setup(await tempDir(t), { logDrainMs: 400 });
  const { session } = await start(true);
  adapter.running = false;
  const done = sessions._checkProcess();
  await wait(100); log('backtrace', { level: 'F', system: true });
  await done;
  const { meta } = await storage.read(session.id);
  assert.equal(meta.endReason, 'APP_EXITED'); assert.ok(meta.durationMs < 300, `duration ${meta.durationMs}`);
  assert.deepEqual(meta.logs, { count: 1, errors: 1, dropped: 0 });
  assert.equal((await storage.readLogs(session.id))[0].message, 'backtrace');
});

test('Stop during the crash wait does not have to wait', async t => {
  const { adapter, sessions, start } = setup(await tempDir(t), { logDrainMs: 60000 });
  await start(true); adapter.running = false;
  const done = sessions._checkProcess(); await wait(50);
  await sessions.stop('SHUTDOWN'); await done;
  assert.equal(sessions.busy, false);
});

test('over the limit the first and the newest lines are kept', async t => {
  const { storage, sessions, start, log } = setup(await tempDir(t), { maxLogs: 10 });
  const { session } = await start(true);
  for (let index = 1; index <= 5000; index++) log(String(index));
  const ended = await sessions.stop();
  const saved = await storage.readLogs(session.id);
  assert.equal(saved.length, 2010); assert.equal(saved[9].message, '10'); assert.equal(saved[10].message, '3001'); assert.equal(saved.at(-1).message, '5000');
  assert.deepEqual([ended.logs.count, ended.logs.dropped], [2010, 2990]);
});

test('when metrics cannot start, the log stream is stopped too', async t => {
  const { adapter, sessions, start } = setup(await tempDir(t));
  adapter.metricFail = true;
  await assert.rejects(start(true), { code: 'TIMEOUT' });
  assert.equal(adapter.logStopped, 1); assert.equal(sessions.busy, false);
});

test('API: live logs, saved pages, export; CSV and JSON never contain log text', { timeout: 20000 }, async t => {
  const service = await createPerfService({ dataDir: await tempDir(t), getSettings: () => ({}), env: { DEVKIT_PERF_MOCK: '1' } });
  t.after(() => service.stop());
  async function call(route, { method = 'GET', data } = {}) {
    const result = {};
    const res = { writeHead(code) { result.code = code; }, end(text) { result.text = text; } };
    await service.handle({ method }, res, new URL('http://x/api/perf' + route), { json: (_, code, value) => Object.assign(result, { code, body: value }), body: async () => data });
    return result;
  }
  const started = await call('/start', { method: 'POST', data: { platform: 'mock', device: 'mock-device-0001', bundle: PKG, logs: true } });
  const { id } = started.body.session;
  await wait(3000);
  assert.ok((await call('/live?afterLog=0')).body.logs.items.length >= 4);
  await call('/stop', { method: 'POST' });
  const all = (await call(`/logs?id=${id}`)).body;
  assert.ok(all.total >= 5); assert.equal(all.items.length, all.total);
  assert.equal((await call(`/logs?id=${id}&level=W`)).body.matched, 1);
  assert.equal((await call(`/logs?id=${id}&q=texture&at=0`)).body.items[0].level, 'W');
  assert.equal((await call(`/logs?id=${id}&level=X`)).code, 400);
  assert.equal((await call('/logs?id=..%2Fx')).code, 400);
  assert.match((await call(`/export?id=${id}&format=log`)).text, /I Unity: \[mock\] Frame tick 1\n/);
  for (const format of ['csv', 'json']) assert.ok(!(await call(`/export?id=${id}&format=${format}`)).text.includes('Frame tick'), format);
});
