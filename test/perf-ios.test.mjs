import test from 'node:test';
import assert from 'node:assert/strict';
import { checkIosTools, parsePythonVersion, PYTHON_MIN } from '../server/perf/ios-tools.mjs';
import { createAdapters, perfConfig, validBundleId } from '../server/perf/index.mjs';

// Fake runner: maps "file args..." to { code, output } or throws ENOENT.
function fakeSystem(table, onPath) {
  const calls = [];
  const run = async (file, args) => {
    const key = [file, ...args].join(' ');
    calls.push(key);
    for (const [pattern, result] of table) if (key.startsWith(pattern)) { if (result instanceof Error) throw result; return result; }
    throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
  };
  const find = async name => onPath[name] || null;
  return { run, find, fileExists: async file => Object.values(onPath).includes(file), calls };
}
const PY = 'C:\\Windows\\py.exe', STORE = 'C:\\Users\\qc\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe';
const probe = "-c import importlib.metadata as m; print(m.version('pymobiledevice3'))";

test('parsePythonVersion accepts only real "Python x.y.z" output', () => {
  assert.equal(parsePythonVersion('Python 3.12.4\n').text, '3.12.4');
  assert.equal(parsePythonVersion('Python was not found; run without arguments to install from the Microsoft Store'), null);
  assert.equal(parsePythonVersion(''), null);
});

test('no Python: reports PYTHON_MISSING with OS specific install help and blocks the device check', async () => {
  for (const platform of ['win32', 'darwin']) {
    const system = fakeSystem([], {});
    const result = await checkIosTools({}, { platform, ...system });
    assert.equal(result.ready, false);
    const python = result.checks.find(check => check.key === 'python');
    assert.equal(python.code, 'PYTHON_MISSING');
    assert.match(python.help.commands[0], platform === 'win32' ? /winget install Python\.Python\.3/ : /brew install python/);
    assert.match(python.help.links[0].url, /^https:\/\/www\.python\.org\/downloads\//);
    assert.match(python.help.restart, /mở lại/);
    if (platform === 'win32') assert.match(python.help.summary, /Add python\.exe to PATH/);
    assert.equal(result.checks.find(check => check.key === 'pmd3').status, 'blocked');
  }
});

test('the Windows Store python alias is treated as missing Python', async () => {
  const system = fakeSystem([[`${STORE} --version`, { code: 9009, output: 'Python was not found; run without arguments to install from the Microsoft Store, or disable this shortcut from Settings > Apps > Advanced app settings > App execution aliases.' }]], { python: STORE });
  const result = await checkIosTools({}, { platform: 'win32', ...system });
  assert.equal(result.ready, false);
  assert.equal(result.checks[0].code, 'PYTHON_MISSING');
});

test('an old Python is reported with the found and required versions', async () => {
  const system = fakeSystem([['/usr/bin/python3 --version', { code: 0, output: 'Python 3.7.9' }]], { python3: '/usr/bin/python3' });
  const result = await checkIosTools({}, { platform: 'darwin', ...system });
  const python = result.checks[0];
  assert.equal(python.code, 'PYTHON_TOO_OLD');
  assert.match(python.message, /3\.7\.9/);
  assert.match(python.message, new RegExp(`${PYTHON_MIN[0]}\\.${PYTHON_MIN[1]}`));
  assert.equal(result.python, '3.7.9');
});

test('Python without pymobiledevice3 gives an install command for that same interpreter', async () => {
  const system = fakeSystem([[`${PY} -3 --version`, { code: 0, output: 'Python 3.12.4' }], [`${PY} -3 ${probe}`, { code: 1, output: 'PackageNotFoundError' }]], { py: PY });
  const result = await checkIosTools({}, { platform: 'win32', ...system });
  assert.equal(result.ready, false);
  assert.equal(result.checks[0].status, 'pass');
  const pmd3 = result.checks.find(check => check.key === 'pmd3');
  assert.equal(pmd3.code, 'PMD3_MISSING');
  assert.equal(pmd3.help.commands[0], 'py -3 -m pip install -U pymobiledevice3');
});

test('ready when Python and pymobiledevice3 are present; invocation uses argv, not a shell', async () => {
  const system = fakeSystem([['/opt/homebrew/bin/python3 --version', { code: 0, output: 'Python 3.12.4' }], [`/opt/homebrew/bin/python3 ${probe}`, { code: 0, output: '4.14.6\n' }]], { python3: '/opt/homebrew/bin/python3' });
  const result = await checkIosTools({}, { platform: 'darwin', ...system });
  assert.equal(result.ready, true);
  assert.deepEqual(result.invocation, { file: '/opt/homebrew/bin/python3', prefixArgs: ['-m', 'pymobiledevice3'] });
  assert.deepEqual(result.checks.map(check => [check.key, check.status]), [['python', 'pass'], ['pmd3', 'pass']]);
  assert.match(result.checks[1].message, /4\.14\.6/);
});

test('a pipx-installed pymobiledevice3 works without a separate Python', async () => {
  const system = fakeSystem([['/Users/qc/.local/bin/pymobiledevice3 --help', { code: 0, output: 'Usage: pymobiledevice3' }]], { pymobiledevice3: '/Users/qc/.local/bin/pymobiledevice3' });
  const result = await checkIosTools({}, { platform: 'darwin', ...system });
  assert.equal(result.ready, true);
  assert.deepEqual(result.invocation, { file: '/Users/qc/.local/bin/pymobiledevice3', prefixArgs: [] });
});

test('each check runs fresh, so installing and pressing Retry is picked up', async () => {
  const table = [];
  const system = fakeSystem(table, { python3: '/usr/bin/python3' });
  assert.equal((await checkIosTools({}, { platform: 'darwin', ...system })).ready, false);
  table.push(['/usr/bin/python3 --version', { code: 0, output: 'Python 3.11.2' }], [`/usr/bin/python3 ${probe}`, { code: 0, output: '4.0.0' }]);
  assert.equal((await checkIosTools({}, { platform: 'darwin', ...system })).ready, true);
});

test('a configured interpreter path takes priority over PATH', async () => {
  const custom = 'D:\\Tools\\Python312\\python.exe';
  const system = fakeSystem([[`${custom} --version`, { code: 0, output: 'Python 3.12.1' }], [`${custom} ${probe}`, { code: 1, output: '' }]], { py: PY });
  const result = await checkIosTools({ pmd3Path: custom }, { platform: 'win32', ...system });
  assert.ok(system.calls.every(call => !call.startsWith(PY)));
  assert.equal(result.checks.find(check => check.key === 'pmd3').help.commands[0], `${custom} -m pip install -U pymobiledevice3`);
});

test('the mock adapter is registered only when DEVKIT_PERF_MOCK is set', () => {
  const getSettings = () => ({});
  assert.deepEqual(Object.keys(createAdapters({ getSettings, env: {} })), ['ios']);
  assert.ok(createAdapters({ getSettings, env: { DEVKIT_PERF_MOCK: '1' } }).mock);
});

test('perf settings fall back to defaults when missing or out of range', () => {
  assert.deepEqual(perfConfig({}), { intervalMs: 1000, reconnectTimeoutMs: 30000 });
  assert.deepEqual(perfConfig({ perf: { intervalMs: 2000, reconnectTimeoutMs: 1 } }), { intervalMs: 2000, reconnectTimeoutMs: 30000 });
});

test('bundle ids must be reverse-DNS and cannot start an option', () => {
  for (const ok of ['com.amanotes.pamadancingroad', 'com.company.my-app', 'vn.game_1.x']) assert.equal(validBundleId(ok), true, ok);
  for (const bad of ['-com.x', 'single', 'com..x', 'com.x;rm', 'com.x y', '', null, 'a.'.repeat(200)]) assert.equal(validBundleId(bad), false, String(bad));
});
