import test from 'node:test';
import assert from 'node:assert/strict';
import { checkIosTools, installIosTool, knownPythonPaths, parsePythonVersion, PYTHON_MIN, WINGET_PYTHON_ID } from '../server/perf/ios-tools.mjs';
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
    const result = await checkIosTools({}, { platform, ...system, known: [] });
    assert.equal(result.ready, false);
    const python = result.checks.find(check => check.key === 'python');
    assert.equal(python.code, 'PYTHON_MISSING');
    assert.match(python.help.commands[0], platform === 'win32' ? /winget install --id Python\.Python\.3\.\d+ --exact --scope user/ : /brew install python/);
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

test('iOS and Android adapters are always registered; the mock only when DEVKIT_PERF_MOCK is set', () => {
  const getSettings = () => ({});
  assert.deepEqual(Object.keys(createAdapters({ getSettings, env: {} })), ['ios', 'android']);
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

const WINGET = 'C:\\Users\\qc\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe', BREW = '/opt/homebrew/bin/brew';
const NEW_PY = 'C:\\Users\\qc\\AppData\\Local\\Programs\\Python\\Python313\\python.exe';

test('missing Python offers an install button when winget / Homebrew works', async () => {
  for (const [platform, name, file, label] of [['win32', 'winget', WINGET, /winget/], ['darwin', 'brew', BREW, /Homebrew/]]) {
    const system = fakeSystem([[`${file} --version`, { code: 0, output: 'v1.9' }]], { [name]: file });
    const help = (await checkIosTools({}, { platform, ...system, known: [] })).checks[0].help;
    assert.equal(help.install.target, 'python');
    assert.match(help.install.label, label);
    assert.equal(help.unavailable, undefined);
  }
});

test('Windows without winget explains why and points to python.org instead of a button', async () => {
  const system = fakeSystem([], {});
  const help = (await checkIosTools({}, { platform: 'win32', ...system, known: [], env: {} })).checks[0].help;
  assert.equal(help.install, undefined);
  assert.match(help.unavailable, /chưa có winget/);
  assert.match(help.unavailable, /python\.org/);
  assert.match(help.links[0].url, /^https:\/\/www\.python\.org\/downloads\/windows\/$/);
});

test('a winget that fails to run counts as missing', async () => {
  const system = fakeSystem([[`${WINGET} --version`, { code: 1, output: 'broken' }]], { winget: WINGET });
  const help = (await checkIosTools({}, { platform: 'win32', ...system, known: [] })).checks[0].help;
  assert.equal(help.install, undefined);
  assert.ok(help.unavailable);
});

test('missing pymobiledevice3 offers an install button', async () => {
  const system = fakeSystem([[`${PY} -3 --version`, { code: 0, output: 'Python 3.12.4' }], [`${PY} -3 ${probe}`, { code: 1, output: '' }]], { py: PY });
  const pmd3 = (await checkIosTools({}, { platform: 'win32', ...system, known: [] })).checks[1];
  assert.deepEqual(pmd3.help.install, { target: 'pmd3', label: 'Cài pymobiledevice3', command: 'py -3 -m pip install -U pymobiledevice3' });
});

test('a Python installed while Devkit runs is found in its usual folder without restarting', async () => {
  const system = fakeSystem([[`${NEW_PY} --version`, { code: 0, output: 'Python 3.13.1' }], [`${NEW_PY} ${probe}`, { code: 0, output: '4.20.0' }]], { other: NEW_PY });
  const result = await checkIosTools({}, { platform: 'win32', ...system, known: [NEW_PY] });
  assert.equal(result.ready, true);
  assert.equal(result.invocation.file, NEW_PY);
});

test('knownPythonPaths lists newest per-user installs first on Windows', async () => {
  const list = async dir => dir.endsWith('Programs\\Python') ? ['Python39', 'Launcher', 'Python313'] : [];
  const paths = await knownPythonPaths('win32', { LOCALAPPDATA: 'C:\\L', ProgramFiles: 'C:\\P' }, list);
  assert.deepEqual(paths, ['C:\\L\\Python\\bin\\python.exe', 'C:\\L\\Programs\\Python\\Python313\\python.exe', 'C:\\L\\Programs\\Python\\Python39\\python.exe']);
  assert.ok((await knownPythonPaths('darwin')).includes('/opt/homebrew/bin/python3'));
});

test('installIosTool runs winget per-user, then rechecks', async () => {
  const table = [[`${WINGET} --version`, { code: 0, output: 'v1.9' }]];
  const system = fakeSystem(table, { winget: WINGET, other: NEW_PY });
  const realRun = system.run;
  system.run = async (file, args, options) => {
    if (file === WINGET && args[0] === 'install') { table.push([`${NEW_PY} --version`, { code: 0, output: 'Python 3.13.1' }]); return { code: 0, output: 'Successfully installed' }; }
    return realRun(file, args, options);
  };
  const logs = [];
  const result = await installIosTool('python', {}, { platform: 'win32', ...system, known: [NEW_PY], log: text => logs.push(text) });
  assert.equal(result.code, 0);
  assert.ok(logs.join('').includes(`--id ${WINGET_PYTHON_ID} --exact --scope user`));
  assert.match(logs.join(''), /Python 3\.13\.1/);
});

test('installIosTool refuses to install Python without winget and never takes a command from the caller', async () => {
  const system = fakeSystem([], {});
  await assert.rejects(installIosTool('python', {}, { platform: 'win32', ...system, known: [], env: {} }), /chưa có winget/);
  await assert.rejects(installIosTool('rm -rf /', {}, { platform: 'win32', ...system }), /Không rõ/);
});

test('installIosTool retries pip with --user when Homebrew Python is externally managed', async () => {
  const PY3 = '/opt/homebrew/bin/python3';
  let installed = false;
  const system = fakeSystem([[`${PY3} --version`, { code: 0, output: 'Python 3.13.1' }]], { python3: PY3 });
  const realRun = system.run, pipCalls = [];
  system.run = async (file, args, options) => {
    if (args.join(' ').includes('importlib.metadata')) return installed ? { code: 0, output: '4.20.0' } : { code: 1, output: '' };
    if (args.includes('pip')) {
      pipCalls.push(args.slice(args.indexOf('install')).join(' '));
      if (!args.includes('--user')) return { code: 1, output: 'error: externally-managed-environment' };
      installed = true; return { code: 0, output: 'Successfully installed pymobiledevice3' };
    }
    return realRun(file, args, options);
  };
  const result = await installIosTool('pmd3', {}, { platform: 'darwin', ...system, known: [] });
  assert.equal(result.code, 0);
  assert.deepEqual(pipCalls, ['install -U pymobiledevice3', 'install -U --user --break-system-packages pymobiledevice3']);
});

test('installIosTool for pymobiledevice3 needs Python first', async () => {
  const system = fakeSystem([], {});
  await assert.rejects(installIosTool('pmd3', {}, { platform: 'darwin', ...system, known: [] }), /Cần cài Python trước/);
});
