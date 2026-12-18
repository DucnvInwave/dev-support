import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validUdid, parseDevices, parseApps, parsePid, parseBool, parseSysmonLine, parseGraphicsLine, parseBatteryLine, classifyError } from '../server/perf/ios-parse.mjs';
import { createIosAdapter } from '../server/perf/ios-adapter.mjs';
import { normalizeSample } from '../public/perf-tools.js';

// Stand-in for `python -m pymobiledevice3`: replays the recorded fixtures. Written to a temp dir
// at runtime so `node --test` does not pick it up as a test file.
const FAKE_PMD3 = `
import { readFileSync } from 'node:fs';
import path from 'node:path';
const dir = process.env.FIXTURES;
const args = process.argv.slice(2).join(' ');
const lines = name => readFileSync(path.join(dir, name), 'utf8').trim().split('\\n');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
if (args.includes('process-id-for-bundle-id')) console.log(args.includes('com.amanotes.pamadancingroad') ? '24195' : '0');
else if (args.includes('sysmon')) {
  process.stderr.write('Monitoring pid=24195, ppid=1, name=DancingRoad\\n');
  for (const line of lines('sysmon-monitor.jsonl')) { console.log(line); await sleep(300); }
  process.stderr.write(readFileSync(path.join(dir, 'stderr-process-exited.txt'), 'utf8'));
  process.exit(1);
} else if (args.includes('graphics')) {
  for (;;) for (const line of lines('graphics.jsonl')) { console.log(line); await sleep(300); }
} else if (args.includes('diagnostics battery monitor')) {
  for (;;) for (const line of lines('battery-monitor.jsonl')) { console.log(line); await sleep(300); }
} else { process.stderr.write('unexpected args'); process.exit(2); }
`;

const fixture = name => readFileSync(new URL(`./fixtures/perf/ios/${name}`, import.meta.url), 'utf8');

test('usbmux list maps trusted and untrusted devices', () => {
  const [ipad, phone] = parseDevices(fixture('usbmux-list.json'));
  assert.deepEqual(ipad, { id: '00008101-000A1B2C3D4E5F60', platform: 'ios', name: 'Test iPad', model: 'iPad13,18', osVersion: 'iPadOS 17.4.1', connection: 'usb', state: 'ready' });
  assert.equal(phone.state, 'untrusted');
  assert.equal(phone.osVersion, '');
  assert.deepEqual(parseDevices('not json'), []);
  assert.equal(validUdid('../../etc'), false);
});

test('apps list keeps bundle id, display name, version and build', () => {
  const apps = parseApps(fixture('apps-list.json'));
  assert.equal(apps.length, 3);
  assert.deepEqual(apps.find(app => app.bundleId === 'com.amanotes.pamadancingroad'), { bundleId: 'com.amanotes.pamadancingroad', name: 'Dancing Road', version: '3.4.3', build: '26121513' });
});

test('pid and developer mode output', () => {
  assert.equal(parsePid('24195\n'), 24195);
  assert.equal(parsePid('0\n'), 0);
  assert.equal(parsePid(''), null);
  assert.equal(parseBool('true\n'), true);
  assert.equal(parseBool('False'), false);
  assert.equal(parseBool('error'), null);
});

test('sysmon lines become CPU and footprint samples; broken lines are flagged, log lines ignored', () => {
  const results = fixture('sysmon-monitor.jsonl').trim().split('\n').map(line => parseSysmonLine(line, 24195));
  const valid = results.filter(Boolean).flat().map(normalizeSample).filter(Boolean);
  assert.equal(valid.length, 18);
  const cpu = valid.find(sample => sample.metric === 'process.cpu');
  assert.equal(cpu.pid, 24195); assert.equal(cpu.unit, 'percent'); assert.ok(cpu.value > 40 && cpu.value < 50);
  assert.equal(valid.find(sample => sample.metric === 'process.memory.footprint').value, 654381120);
  assert.ok(results.some(result => result && result.length === 1 && normalizeSample(result[0]) === null), 'torn line is reported, not dropped silently');
  assert.ok(results.includes(null), 'log line is ignored');
});

test('graphics lines become display-wide FPS and whole-GPU utilization', () => {
  const samples = fixture('graphics.jsonl').trim().split('\n').flatMap(parseGraphicsLine).map(normalizeSample);
  assert.ok(samples.every(sample => sample.pid === null));
  const fps = samples.filter(sample => sample.metric === 'display.fps'), gpu = samples.filter(sample => sample.metric === 'gpu.utilization');
  assert.ok(fps.every(sample => sample.scope === 'display') && fps.some(sample => sample.value >= 55));
  assert.equal(gpu.length, fps.length);
  assert.ok(gpu.every(sample => sample.scope === 'device' && sample.unit === 'percent' && sample.value > 50 && sample.value < 60));
});

test('battery monitor lines become temperature in °C and level, plus the charging state', () => {
  const results = fixture('battery-monitor.jsonl').trim().split('\n').map(parseBatteryLine);
  assert.equal(results[0], null, 'banner line is ignored');
  const first = results[1].samples.map(normalizeSample);
  assert.deepEqual(first.map(sample => [sample.metric, sample.value, sample.unit]), [['device.battery.temperature', 29.39, '°C'], ['device.battery.level', 91, 'percent']]);
  assert.deepEqual(results.slice(1).map(result => result.charging), [false, false, true, true]);
  assert.equal(normalizeSample(parseBatteryLine('{"Temperature": 29').samples[0]), null, 'torn line is reported');
});

test('sysmon threadCount becomes a thread sample when requested', () => {
  const samples = parseSysmonLine('{"pid": 24195, "cpuUsage": 40.5, "physFootprint": 1000, "threadCount": 48}', 24195).map(normalizeSample);
  assert.deepEqual(samples.find(sample => sample.metric === 'process.threads'), { metric: 'process.threads', scope: 'process', pid: 24195, value: 48, unit: 'threads', quality: 'ok', source: 'sysmon' });
});

test('stderr is mapped to Devkit error codes', () => {
  assert.equal(classifyError(fixture('stderr-process-exited.txt')).code, 'APP_NOT_RUNNING');
  assert.equal(classifyError(fixture('stderr-process-not-found.txt')).code, 'APP_NOT_RUNNING');
  assert.equal(classifyError(fixture('stderr-device-not-found.txt')).code, 'DEVICE_DISCONNECTED');
  assert.equal(classifyError('PairingDialogResponsePending').code, 'TRUST_REQUIRED');
  assert.equal(classifyError('boom: something odd').code, 'SERVICE_UNAVAILABLE');
});

test('streams replay fixtures, keep the PID and report the app exit', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'devkit-fake-pmd3-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'fake-pmd3.mjs');
  writeFileSync(script, FAKE_PMD3);
  process.env.FIXTURES = fileURLToPath(new URL('./fixtures/perf/ios/', import.meta.url));
  const invocation = { file: process.execPath, prefixArgs: [script] };
  const adapter = createIosAdapter({ getSettings: () => ({}), check: async () => ({ ready: true, invocation, pmd3: 'fake', checks: [] }) });
  const device = '00008101-000A1B2C3D4E5F60';
  assert.equal((await adapter.resolveProcess(device, 'com.amanotes.pamadancingroad')).pid, 24195);
  await assert.rejects(adapter.resolveProcess(device, 'com.example.closed'), { code: 'APP_NOT_RUNNING' });
  await assert.rejects(adapter.resolveProcess('bad id', 'com.example.closed'), { code: 'INVALID_INPUT' });

  const samples = [];
  let exited;
  const ended = new Promise(resolve => { exited = resolve; });
  const events = [];
  const handle = await adapter.startStreams({ deviceId: device, pid: 24195, intervalMs: 300 }, { onSample: sample => samples.push(sample), onEvent: event => { events.push(event); if (event.type === 'process.exited') exited(); } });
  t.after(() => handle.stop());
  assert.deepEqual(handle.metrics, ['process.cpu', 'process.memory.footprint', 'display.fps', 'gpu.utilization', 'device.battery.temperature', 'device.battery.level']);
  await ended;
  await handle.stop();
  const metrics = new Set(samples.filter(normalizeSample).map(sample => sample.metric));
  assert.deepEqual([...metrics].sort(), ['device.battery.level', 'device.battery.temperature', 'display.fps', 'gpu.utilization', 'process.cpu', 'process.memory.footprint']);
  const charging = events.filter(event => event.type === 'battery.charging').map(event => event.charging);
  assert.deepEqual(charging.slice(0, 2), [false, true], 'only changes of the charging state are reported');
  assert.ok(samples.filter(normalizeSample).filter(sample => sample.pid !== null).every(sample => sample.pid === 24195));
});
