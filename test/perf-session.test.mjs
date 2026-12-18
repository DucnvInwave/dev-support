import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPerfStorage } from '../server/perf/storage.mjs';
import { createPerfSessions } from '../server/perf/session.mjs';
import { perfError } from '../server/perf/errors.mjs';

function fakeAdapter() {
  const adapter = {
    id: 'fake', pid: 123, running: true, stopped: 0, sink: null,
    async checkDevice() { return { ready: true, device: { model: 'iPhone15,2', osVersion: '17.5' }, capabilities: { 'process.cpu': { status: 'supported', unit: 'percent', scope: 'process', source: 'fake' }, 'display.fps': { status: 'unsupported', reason: 'Không có dịch vụ đồ họa', unit: 'frames/s', scope: 'display', source: 'fake' } } }; },
    async resolveProcess() { if (!adapter.running) throw perfError('APP_NOT_RUNNING', 'not running'); return { pid: adapter.pid, name: 'Game', version: '1.0', build: '7' }; },
    async startStreams(context, sink) { adapter.sink = sink; adapter.context = context; return { metrics: ['process.cpu'], async stop() { adapter.stopped++; } }; },
    emit(value, extra = {}) { adapter.sink.onSample({ metric: 'process.cpu', scope: 'process', pid: 123, value, unit: 'percent', quality: 'ok', source: 'fake', ...extra }); }
  };
  return adapter;
}

async function setup(t, { storageOverride } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'devkit-perf-session-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = storageOverride ? storageOverride(createPerfStorage(dir)) : createPerfStorage(dir);
  await storage.init();
  const clock = { t: 1000, mono() { return this.t; }, now() { return Date.UTC(2026, 11, 17, 9) + this.t; } };
  const adapter = fakeAdapter();
  const sessions = createPerfSessions({ storage, adapters: { ios: adapter }, clock, timers: { setInterval: () => 0, clearInterval() {} }, getConfig: () => ({ intervalMs: 1000, reconnectTimeoutMs: 30000 }) });
  const start = () => sessions.start({ platform: 'ios', deviceId: '00008110-001A2B3C4D5E6F70', bundleId: 'com.amanotes.pamadancingroad', note: 'Gameplay 10 bài' });
  return { storage, clock, adapter, sessions, start };
}

test('only one session can record at a time', async t => {
  const { sessions, start } = await setup(t);
  const first = await start();
  await assert.rejects(start(), { code: 'SESSION_RUNNING' });
  assert.equal(sessions.snapshot().session.id, first.session.id);
});

test('samples get sequence, monotonic elapsed time and UTC timestamp; invalid values are dropped, not zeroed', async t => {
  const { sessions, start, adapter, clock } = await setup(t);
  await start();
  clock.t += 1000; adapter.emit(40);
  clock.t += 1000; adapter.emit(NaN); adapter.emit(Infinity);
  clock.t += 1000; adapter.emit(60);
  const live = sessions.snapshot();
  assert.deepEqual(live.samples.map(sample => [sample.seq, sample.elapsedMs, sample.value]), [[1, 1000, 40], [2, 3000, 60]]);
  assert.equal(live.samples[0].timestamp, '2026-12-17T09:00:02.000Z');
  assert.equal(live.events.filter(event => event.type === 'sample.invalid').length, 1, 'invalid samples are reported once per window');
  assert.equal(live.metrics['process.cpu'].mean, 50);
  assert.equal(live.metrics['process.cpu'].max, 60);
  assert.equal(live.session.deviceId, undefined, 'the raw UDID is not sent to the UI');
  assert.deepEqual(sessions.snapshot(1).samples.map(sample => sample.seq), [2]);
});

test('a silent stream becomes stale with a gap event and recovers without zero filling', async t => {
  const { sessions, start, adapter, clock } = await setup(t);
  await start();
  clock.t += 1000; adapter.emit(10);
  adapter.sink.onEvent({ type: 'device.disconnected' });
  clock.t += 3500; sessions._tick();
  let live = sessions.snapshot();
  assert.equal(live.session.state, 'degraded');
  assert.equal(live.metrics['process.cpu'].stale, true);
  assert.equal(live.events.find(event => event.type === 'stream.gap').reason, 'DEVICE_DISCONNECTED');
  clock.t += 6000; adapter.emit(12);
  live = sessions.snapshot();
  assert.equal(live.session.state, 'recording');
  assert.equal(live.metrics['process.cpu'].stale, false);
  assert.ok(live.events.some(event => event.type === 'stream.resume'));
  assert.equal(live.samples.length, 2);
});

test('the session ends as interrupted when the device does not come back in time, keeping its samples', async t => {
  const { sessions, start, adapter, clock, storage } = await setup(t);
  await start();
  clock.t += 1000; adapter.emit(10);
  clock.t += 3500; sessions._tick();
  clock.t += 31000; sessions._tick();
  const ended = await sessions.stop();
  assert.equal(ended.status, 'interrupted');
  assert.equal(ended.endReason, 'RECONNECT_TIMEOUT');
  const data = await storage.read(ended.id);
  assert.equal(data.samples.length, 1);
  assert.equal(adapter.stopped, 1);
});

test('a new PID ends the session and never joins the new process into it', async t => {
  const { sessions, start, adapter, clock, storage } = await setup(t);
  const { session } = await start();
  clock.t += 1000; adapter.emit(10);
  adapter.pid = 456;
  adapter.emit(99, { pid: 456 });
  await sessions._checkProcess();
  const ended = await sessions.stop();
  assert.equal(ended.endReason, 'PID_CHANGED');
  const data = await storage.read(session.id);
  assert.ok(data.events.some(event => event.type === 'process.changed' && event.newPid === 456));
  assert.ok(data.samples.every(sample => sample.pid === 123));
});

test('an exited app ends the session as completed', async t => {
  const { sessions, start, adapter } = await setup(t);
  await start();
  adapter.running = false;
  await sessions._checkProcess();
  const ended = await sessions.stop();
  assert.equal(ended.endReason, 'APP_EXITED');
  assert.equal(sessions.snapshot().active, false);
});

test('stop is idempotent, stops streams once and writes the summary', async t => {
  const { sessions, start, adapter, clock, storage } = await setup(t);
  await start();
  for (const value of [10, 20, 30]) { clock.t += 1000; adapter.emit(value); }
  const [first, second] = await Promise.all([sessions.stop(), sessions.stop()]);
  const third = await sessions.stop();
  assert.equal(first.id, second.id); assert.deepEqual(third, first);
  assert.equal(adapter.stopped, 1);
  const meta = await storage.readMeta(first.id);
  assert.equal(meta.status, 'completed');
  assert.equal(meta.summary['process.cpu'].validCount, 3);
  assert.equal(meta.summary['process.cpu'].median, 20);
  assert.match(meta.summary['display.fps'].unavailable, /đồ họa/);
  assert.equal(meta.note, 'Gameplay 10 bài');
});

test('markers accept presets or short custom text and require a recording session', async t => {
  const { sessions, start, clock } = await setup(t);
  assert.throws(() => sessions.marker('Show Ads'), { code: 'NO_SESSION' });
  await start();
  clock.t += 42000;
  const marker = sessions.marker('Show Ads');
  assert.equal(marker.elapsedMs, 42000); assert.equal(marker.preset, true);
  assert.equal(sessions.marker('  Boss level  ').label, 'Boss level');
  for (const bad of ['', '   ', 'x'.repeat(101), 'a\nb', 42]) assert.throws(() => sessions.marker(bad), { code: 'INVALID_INPUT' });
});

test('a disk write failure stops recording safely and reports STORAGE_FAILED', async t => {
  const { sessions, start, adapter, clock } = await setup(t, { storageOverride: storage => ({ ...storage, init: storage.init.bind(storage), append: async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); } }) });
  await start();
  clock.t += 1000; adapter.emit(10);
  await sessions._flush();
  const ended = await sessions.stop();
  assert.equal(ended.status, 'failed');
  assert.equal(ended.error.code, 'STORAGE_FAILED');
  assert.match(ended.error.message, /ENOSPC/);
});

test('a session records who started it; older sessions without origin still load', async t => {
  const { sessions, storage } = await setup(t);
  const started = await sessions.start({ platform: 'ios', deviceId: '00008110-001A2B3C4D5E6F70', bundleId: 'com.amanotes.pamadancingroad', origin: 'mcp' });
  assert.equal(started.session.origin, 'mcp');
  const ended = await sessions.stop();
  assert.equal((await storage.readMeta(ended.id)).origin, 'mcp');
  const { origin, ...legacy } = await storage.readMeta(ended.id);
  await storage.writeMeta(legacy);
  assert.equal((await storage.list())[0].origin, undefined);
  const second = await sessions.start({ platform: 'ios', deviceId: '00008110-001A2B3C4D5E6F70', bundleId: 'com.amanotes.pamadancingroad' });
  assert.equal(second.session.origin, 'ui');
});
