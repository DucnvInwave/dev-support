import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseAdbDevices, parseGetprop, parsePackages, parsePidof, parsePackageVersion, parseProcStat, parseCpuTotal, cpuPercent,
  parseMeminfoPss, parseBattery, parseThermalStatus, parseGpuBusy, layerCandidates, layerActivity, isAdLayer, parseLatency, framesSince, classifyAdbError
} from '../server/perf/android-parse.mjs';
import { createAndroidAdapter } from '../server/perf/android-adapter.mjs';
import { normalizeSample, displayValue } from '../public/perf-tools.js';

// Git on Windows checks fixtures out with CRLF; adb output reaching the parsers is LF (the adapter strips \r).
const fixture = name => readFileSync(new URL(`./fixtures/perf/android/${name}`, import.meta.url), 'utf8').replace(/\r/g, '');
const PKG = 'com.amanotes.pamadancingroad';

test('adb devices and getprop', () => {
  const devices = parseAdbDevices(`${fixture('adb-devices.txt')}emulator-5554 unauthorized usb:1-1 transport_id:3\n`);
  assert.deepEqual(devices[0], { serial: '0123456789ab', state: 'device', model: '2201117TG', device: 'spes', usb: true });
  assert.equal(devices[1].state, 'unauthorized');
  assert.equal(parseAdbDevices('192.168.1.5:5555 device product:x model:Pixel_7 device:panther')[0].usb, false);
  const props = parseGetprop(fixture('getprop.txt'));
  assert.equal(props['ro.product.marketname'], 'Redmi Note 11');
  assert.equal(props['ro.build.version.sdk'], '33');
});

test('packages, pid and app version', () => {
  assert.ok(parsePackages(fixture('pm-list-packages.txt')).includes(PKG));
  assert.deepEqual(parsePidof('18268\n'), [18268]);
  assert.deepEqual(parsePidof('12 34\n'), [12, 34]);
  assert.deepEqual(parsePidof(''), []);
  assert.deepEqual(parsePackageVersion(fixture('dumpsys-package.txt')), { version: '3.4.4', build: '26121608' });
});

test('CPU from two /proc reads is percent of one core; threads come from the same line', () => {
  const lines = fixture('proc-stat.txt').split('\n').filter(Boolean);
  const first = parseProcStat(lines[0]), second = parseProcStat(lines[2]);
  assert.equal(first.pid, 18268);
  assert.ok(first.threads > 1);
  const value = cpuPercent({ ticks: first.ticks, total: parseCpuTotal(lines[1]) }, { ticks: second.ticks, total: parseCpuTotal(lines[3]) }, 8);
  assert.ok(value > 0 && value < 800, `cpu ${value}`);
  assert.equal(parseProcStat('123 (a b) c) S 1 2'), null, 'too few fields');
  assert.equal(parseProcStat('42 (Unity Main) S ' + Array(30).fill(7).join(' ')).pid, 42, 'name with spaces');
  assert.equal(cpuPercent(null, { ticks: 1, total: 1 }, 8), null);
});

test('PSS, battery, thermal status and GPU busy', () => {
  assert.equal(parseMeminfoPss(fixture('dumpsys-meminfo.txt')) / 1024 > 1000, true);
  assert.equal(parseMeminfoPss('  TOTAL    51234    40000'), 51234 * 1024, 'older Android format');
  assert.deepEqual(parseBattery(fixture('dumpsys-battery.txt')), { temperature: 30.2, level: 28, charging: true });
  assert.equal(parseThermalStatus(fixture('dumpsys-thermalservice.txt')), 0);
  assert.equal(parseThermalStatus('nothing'), null);
  assert.ok(Math.abs(parseGpuBusy(fixture('kgsl-gpubusy.txt')) - 886688 / 1012970 * 100) < 1e-9);
  assert.equal(parseGpuBusy('0 0'), null);
  assert.equal(displayValue('device.thermal.status', 3), '3 · Nóng');
});

test('the game SurfaceView layer is preferred; the activity name labels the layer', () => {
  const candidates = layerCandidates(fixture('surfaceflinger-list.txt'), PKG);
  assert.match(candidates[0], /^SurfaceView\[.*\]\(BLAST\)#\d+$/);
  assert.ok(candidates.every(line => !/ActivityRecord|Background for|Bounds for|StatusBar/.test(line)));
  assert.equal(layerActivity(candidates[0]), 'DRUnityPlayerActivity');
  assert.equal(layerActivity(`f252c45 ${PKG}/com.unity3d.ads.adplayer.FullScreenWebViewDisplay#76092`), 'FullScreenWebViewDisplay');
  assert.equal(isAdLayer(`d73bb25 ${PKG}/com.bytedance.sdk.openadsdk.activity.single.TTFullScreenExpressVideoActivity#9`, PKG), true);
  assert.equal(isAdLayer(`f252c45 ${PKG}/com.unity3d.ads.adplayer.FullScreenWebViewDisplay#76092`, PKG), true);
  assert.equal(isAdLayer(candidates[0], PKG), false);
  assert.equal(isAdLayer(`x ${PKG}/.DRUnityPlayerActivity#1`, PKG), false);
  assert.deepEqual(layerCandidates(`x ${PKG}/A#1\nSurfaceView[${PKG}/A]#2\nevil' ${PKG}/B#3`, PKG), [`SurfaceView[${PKG}/A]#2`, `x ${PKG}/A#1`], 'a name with a quote is never used in a shell command');
});

test('FPS from SurfaceFlinger present times', () => {
  const latency = parseLatency(fixture('surfaceflinger-latency.txt'));
  assert.equal(latency.refreshNs, 16666666);
  assert.ok(latency.presents.length > 100);
  const span = (latency.presents.at(-1) - latency.presents[0]) / 1e9;
  const fps = (latency.presents.length - 1) / span;
  assert.ok(fps > 40 && fps <= 61, `fixture fps ${fps}`);
  // First read only remembers where we are; the next read counts new frames.
  const frame = 16666666, base = 1e15;
  const read = (from, count) => parseLatency(`${frame}\n${Array.from({ length: count }, (_, i) => `0\t${base + (from + i) * frame}\t0`).join('\n')}\n`);
  const first = framesSince(read(0, 60), null, 1000);
  assert.equal(first.fps, null);
  const second = framesSince(read(60, 60), first.last, 1000);
  assert.ok(Math.abs(second.fps - 60) < 0.5, `steady 60 → ${second.fps}`);
  assert.equal(framesSince(read(60, 60), second.last, 1000).fps, 0, 'no new frame → idle');
  assert.equal(framesSince(parseLatency(`${frame}\n`), null, 1000).fps, 0, 'layer without frames → 0');
  // Buffer overflow (10 s interval, only the last 127 frames are kept): measure over visible frames.
  const overflow = framesSince(read(600, 127), second.last, 10000);
  assert.ok(Math.abs(overflow.fps - 60) < 0.5, `overflow → ${overflow.fps}`);
});

test('adb errors map to Devkit codes', () => {
  assert.equal(classifyAdbError("error: device unauthorized.\nThis adb server's $ADB_VENDOR_KEYS is not set").code, 'TRUST_REQUIRED');
  assert.equal(classifyAdbError("error: device '0123' not found").code, 'DEVICE_DISCONNECTED');
  assert.equal(classifyAdbError('error: device offline').code, 'DEVICE_DISCONNECTED');
  assert.equal(classifyAdbError('weird').code, 'SERVICE_UNAVAILABLE');
});

// Stand-in for adb: answers each command from the fixtures. The loops print a few blocks, the game
// layer disappears for a moment (an ad on top) and the process exits at the end.
const FAKE_ADB = `
import { readFileSync } from 'node:fs';
import path from 'node:path';
const dir = process.env.FIXTURES, read = name => readFileSync(path.join(dir, name), 'utf8').replace(/\\r/g, '');
const args = process.argv.slice(2), script = args.at(-1) || '';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = text => process.stdout.write(text.endsWith('\\n') ? text : text + '\\n');
const frame = 16666666; let clock = 1e15;
const frames = count => { const rows = []; for (let i = 0; i < count; i++) { clock += frame; rows.push('0\\t' + clock + '\\t0'); } return frame + '\\n' + rows.join('\\n'); };
const stat = read('proc-stat.txt').split('\\n').filter(Boolean);
if (args[0] === 'version') out('Android Debug Bridge version 1.0.41');
else if (args[0] === 'devices') out(read('adb-devices.txt'));
else if (script === 'getprop') out(read('getprop.txt'));
else if (script.startsWith('echo @@P')) out('@@P\\n' + read('getprop.txt') + '@@N\\n8\\n@@G\\n' + read('kgsl-gpubusy.txt') + '@@T\\nThermal Status: 0\\n@@B\\n' + read('dumpsys-battery.txt') + '@@E');
else if (script === 'pm list packages -3') out(read('pm-list-packages.txt'));
else if (script.startsWith('pidof')) out(script.endsWith('${PKG}') ? '18268' : '');
else if (script.startsWith('dumpsys package')) out(read('dumpsys-package.txt'));
else if (script === 'nproc') out('8');
else if (script === 'dumpsys SurfaceFlinger --list') out(read('surfaceflinger-list.txt'));
else if (script.startsWith('echo @@C')) out(script.split('echo @@C;').slice(1).map((part, i) => '@@C\\n' + (i === 0 ? frames(30) : frame)).join('\\n') + '\\n@@E');
else if (script.startsWith('p=') && script.includes('@@S')) {
  for (let i = 0; i < 8; i++) {
    // Blocks 2-4: the layer is gone (only the refresh line) to exercise the "no frames" path.
    const latency = i >= 2 && i <= 4 ? String(frame) : frames(60);
    out('@@S\\n' + stat[i % 2 ? 2 : 0] + '\\n' + stat[i % 2 ? 3 : 1] + '\\n@@G\\n' + read('kgsl-gpubusy.txt') + '@@L\\n' + latency + '\\n@@E');
    await sleep(120);
  }
  out('@@GONE');
} else if (script.startsWith('p=') && script.includes('@@M')) {
  // Plain 'dumpsys meminfo <pid>' freezes the game ~0.2 s per read; the adapter must use --local.
  if (!script.includes('dumpsys meminfo --local')) { process.stderr.write('meminfo without --local'); process.exit(3); }
  for (;;) { out('@@M\\n           TOTAL PSS:   786432            TOTAL RSS:   900000\\n@@B\\n' + read('dumpsys-battery.txt') + '@@T\\nThermal Status: 0\\n@@E'); await sleep(150); }
} else { process.stderr.write('unexpected: ' + args.join(' ')); process.exit(2); }
`;

test('Android adapter: tools, device check, process and streams with the fake adb', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'devkit-fake-adb-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'fake-adb.mjs');
  writeFileSync(script, FAKE_ADB);
  const fixtures = fileURLToPath(new URL('./fixtures/perf/android/', import.meta.url));
  const spawnAdb = (adb, args) => spawn(process.execPath, [script, ...args], { env: { ...process.env, FIXTURES: fixtures }, windowsHide: true });
  const adapter = createAndroidAdapter({ getSettings: () => ({}), tools: async () => ({ adb: 'fake-adb' }), spawnAdb });

  assert.equal((await adapter.tools()).checks[0].message, 'ADB 1.0.41');
  const [device] = await adapter.listDevices();
  assert.deepEqual(device, { id: '0123456789ab', platform: 'android', name: 'Redmi Note 11', model: '2201117TG', osVersion: 'Android 13', connection: 'usb', state: 'ready' });
  const check = await adapter.checkDevice(device.id);
  assert.equal(check.ready, true);
  assert.equal(check.capabilities['gpu.utilization'].status, 'supported');
  assert.equal(check.capabilities['device.thermal.status'].status, 'supported');
  await assert.rejects(adapter.checkDevice('ffff'), { code: 'DEVICE_NOT_FOUND' });
  assert.ok((await adapter.listApps(device.id)).some(app => app.bundleId === PKG));
  assert.deepEqual(await adapter.resolveProcess(device.id, PKG), { pid: 18268, name: PKG, version: '3.4.4', build: '26121608' });
  await assert.rejects(adapter.resolveProcess(device.id, 'com.example.closed'), { code: 'APP_NOT_RUNNING' });
  await assert.rejects(adapter.resolveProcess('bad id!', PKG), { code: 'INVALID_INPUT' });

  const samples = [], events = [];
  let exited;
  const ended = new Promise(resolve => { exited = resolve; });
  const handle = await adapter.startStreams({ deviceId: device.id, bundleId: PKG, pid: 18268, intervalMs: 500 }, { onSample: sample => samples.push(sample), onEvent: event => { events.push(event); if (event.type === 'process.exited') exited(); } });
  t.after(() => handle.stop());
  assert.deepEqual(handle.metrics, ['process.cpu', 'process.memory.pss']);
  await ended;
  await handle.stop();
  const valid = samples.map(normalizeSample).filter(Boolean);
  const metrics = new Set(valid.map(sample => sample.metric));
  for (const metric of ['process.cpu', 'process.threads', 'gpu.utilization', 'surface.fps', 'process.memory.pss', 'device.battery.temperature', 'device.battery.level', 'device.thermal.status']) assert.ok(metrics.has(metric), metric);
  const fps = valid.filter(sample => sample.metric === 'surface.fps').map(sample => sample.value);
  assert.ok(fps.includes(0), 'a gone layer reads as 0 FPS, not as missing');
  assert.ok(fps.some(value => value > 55 && value <= 63), `game frames read near 60 FPS: ${fps}`);
  assert.equal(valid.find(sample => sample.metric === 'process.memory.pss').value, 786432 * 1024);
  assert.ok(valid.filter(sample => sample.pid !== null).every(sample => sample.pid === 18268));
  assert.deepEqual(events.find(event => event.type === 'surface.layer'), { type: 'surface.layer', label: 'DRUnityPlayerActivity', ad: false });
  assert.deepEqual(events.filter(event => event.type === 'battery.charging'), [{ type: 'battery.charging', charging: true }]);
});
