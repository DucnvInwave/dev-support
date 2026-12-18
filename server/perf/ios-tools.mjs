import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { execute, findOnPath, exists, commandEnvironment } from '../tools.mjs';

// Pin after the hardware PoC (tasks group 1). Until then the install command is unpinned.
export const PYTHON_MIN = [3, 9];
export const PMD3_PIN = '';
const CHECK_TIMEOUT = 15000;
const INSTALL_TIMEOUT = 20 * 60 * 1000;
export const WINGET_PYTHON_ID = 'Python.Python.3.13';

// Split on both separators: a settings path may use either style regardless of the host OS.
const fileName = file => String(file).split(/[\\/]/).pop();
const PYTHON_NAME = /^(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$/i;
export const validToolPath = value => typeof value === 'string' && value.length <= 2048 && !/[\r\n\0]/.test(value);

export function parsePythonVersion(output) {
  const match = /^Python (\d+)\.(\d+)\.(\d+)/m.exec(String(output || ''));
  return match ? { major: +match[1], minor: +match[2], patch: +match[3], text: `${match[1]}.${match[2]}.${match[3]}` } : null;
}
const atLeast = (version, [major, minor]) => version.major > major || (version.major === major && version.minor >= minor);

const WINGET_ARGS = ['install', '--id', WINGET_PYTHON_ID, '--exact', '--scope', 'user', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'];

/**
 * Install help for Python. `installer` is the package manager found on this computer
 * (winget on Windows, Homebrew on macOS) or null; without one the help only links to python.org.
 */
export function pythonInstallHelp(platform, installer = null) {
  const windows = platform === 'win32';
  const command = windows ? `winget ${WINGET_ARGS.join(' ')}` : 'brew install python';
  const help = windows ? {
    summary: 'Cài Python 3 cho Windows. Nếu cài bằng bộ cài tải về, nhớ tick "Add python.exe to PATH" ở màn hình đầu tiên.',
    commands: [command],
    links: [{ label: 'Tải Python cho Windows từ python.org', url: 'https://www.python.org/downloads/windows/' }],
    restart: 'Cài xong bấm Kiểm tra lại. Nếu Devkit vẫn chưa thấy Python, thoát hẳn Devkit (cả ở khay hệ thống) rồi mở lại để nhận PATH mới.'
  } : {
    summary: 'Cài Python 3 cho macOS bằng Homebrew hoặc bộ cài chính thức.',
    commands: [command],
    links: [{ label: 'Tải Python cho macOS từ python.org', url: 'https://www.python.org/downloads/macos/' }],
    restart: 'Cài xong bấm Kiểm tra lại. Nếu Devkit vẫn chưa thấy Python, thoát hẳn Devkit rồi mở lại để nhận PATH mới.'
  };
  if (installer) help.install = { target: 'python', label: windows ? 'Cài Python bằng winget' : 'Cài Python bằng Homebrew', command };
  else help.unavailable = windows
    ? 'Máy này chưa có winget (App Installer) nên Devkit không tự cài Python được. Hãy tải bộ cài từ trang chủ python.org ở link bên dưới, chạy và tick "Add python.exe to PATH".'
    : 'Máy này chưa có Homebrew nên Devkit không tự cài Python được. Hãy tải bộ cài từ trang chủ python.org ở link bên dưới.';
  return help;
}

/** Where the official installers, winget, the Python install manager and Homebrew put Python when PATH is stale. */
export async function knownPythonPaths(platform = process.platform, env = commandEnvironment(), list = readdir) {
  if (platform !== 'win32') return ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/Library/Frameworks/Python.framework/Versions/Current/bin/python3'];
  const join = path.win32.join, result = [];
  const local = env.LOCALAPPDATA, programs = env.ProgramFiles || env.PROGRAMFILES;
  if (local) result.push(join(local, 'Python', 'bin', 'python.exe'));
  for (const root of [local && join(local, 'Programs', 'Python'), programs].filter(Boolean)) {
    const names = await list(root).catch(() => []);
    // Newest first: Python313 before Python39.
    for (const name of names.filter(name => /^Python3\d+$/i.test(name)).sort((a, b) => +b.slice(7) - +a.slice(7))) result.push(join(root, name, 'python.exe'));
  }
  return result;
}

async function findInstaller(platform, { run, find, fileExists, env }) {
  const candidates = platform === 'win32'
    ? [await find('winget'), env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'winget.exe')]
    : [await find('brew'), '/opt/homebrew/bin/brew', '/usr/local/bin/brew'];
  for (const file of candidates.filter(Boolean)) {
    if (!await fileExists(file)) continue;
    const works = await run(file, ['--version'], { timeout: CHECK_TIMEOUT }).then(result => result.code === 0, () => false);
    if (works) return file;
  }
  return null;
}

/** The command a user would type for this interpreter; quoted when it is an explicit path. */
function displayCommand(candidate) {
  const file = candidate.display || (/\s/.test(candidate.file) ? `"${candidate.file}"` : candidate.file);
  return [file, ...candidate.args].join(' ');
}

async function pythonCandidates(settings, platform, { find, fileExists, known }) {
  const custom = settings.pmd3Path?.trim();
  if (custom && PYTHON_NAME.test(fileName(custom))) return [{ file: custom, args: /^py(\.exe)?$/i.test(fileName(custom)) ? ['-3'] : [], display: null }];
  const names = platform === 'win32' ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]];
  const result = [];
  for (const [name, args] of names) { const file = await find(name); if (file) result.push({ file, args, display: name }); }
  // A Python installed while Devkit is open is not on Devkit's PATH yet; look in the usual folders too.
  for (const file of await known) if (!result.some(item => item.file === file) && await fileExists(file)) result.push({ file, args: [], display: null });
  return result;
}

/**
 * Check what the iOS adapter needs on this computer: Python 3 >= PYTHON_MIN and the
 * pymobiledevice3 package. Detects only; installing is installIosTool(), run when the user asks. Runs fresh on every call.
 */
export async function checkIosTools(settings = {}, { platform = process.platform, run = execute, find = findOnPath, fileExists = exists, env = commandEnvironment(), known } = {}) {
  const checks = [];
  const custom = settings.pmd3Path?.trim();
  let python = null, tooOld = null;
  for (const candidate of await pythonCandidates(settings, platform, { find, fileExists, known: known ?? knownPythonPaths(platform, env) })) {
    let result;
    try { result = await run(candidate.file, [...candidate.args, '--version'], { timeout: CHECK_TIMEOUT }); } catch { continue; }
    // The Windows Store alias exits with an error and prints no version: treated as missing.
    const version = result.code === 0 ? parsePythonVersion(result.output) : null;
    if (!version || version.major !== 3) continue;
    if (!atLeast(version, PYTHON_MIN)) { tooOld ||= { ...candidate, version }; continue; }
    python = { ...candidate, version }; break;
  }

  let invocation = null, pmd3Version = '';
  const pythonHelp = async () => pythonInstallHelp(platform, await findInstaller(platform, { run, find, fileExists, env }));
  if (python) {
    checks.push({ key: 'python', label: 'Python 3', status: 'pass', message: `Python ${python.version.text} (${displayCommand(python)})` });
    const probe = await run(python.file, [...python.args, '-c', "import importlib.metadata as m; print(m.version('pymobiledevice3'))"], { timeout: CHECK_TIMEOUT }).catch(error => ({ code: 1, output: error.message }));
    pmd3Version = probe.code === 0 ? (/^\s*(\d+\.\d+[\w.+-]*)/m.exec(probe.output)?.[1] || '') : '';
    if (pmd3Version) invocation = { file: python.file, prefixArgs: [...python.args, '-m', 'pymobiledevice3'] };
  } else {
    // pipx-style installs ship their own Python; accept a working pymobiledevice3 executable.
    const exe = custom && !PYTHON_NAME.test(fileName(custom)) ? (await fileExists(custom) ? custom : null) : await find('pymobiledevice3');
    const works = exe && await run(exe, ['--help'], { timeout: CHECK_TIMEOUT }).then(result => result.code === 0, () => false);
    if (works) {
      checks.push({ key: 'python', label: 'Python 3', status: 'pass', message: 'Dùng Python đi kèm pymobiledevice3 (ví dụ cài bằng pipx).' });
      invocation = { file: exe, prefixArgs: [] }; pmd3Version = 'đã cài';
    } else if (tooOld) {
      checks.push({ key: 'python', label: 'Python 3', status: 'fail', code: 'PYTHON_TOO_OLD', message: `Python ${tooOld.version.text} quá cũ. Cần Python ${PYTHON_MIN.join('.')} trở lên.`, help: await pythonHelp() });
    } else {
      checks.push({ key: 'python', label: 'Python 3', status: 'fail', code: 'PYTHON_MISSING', message: custom ? `Không chạy được Python hoặc pymobiledevice3 tại đường dẫn trong Cài đặt: ${custom}` : 'Chưa có Python trên máy tính này. Đo iOS cần Python 3 và pymobiledevice3.', help: await pythonHelp() });
    }
  }

  if (python && !pmd3Version) {
    const command = `${displayCommand(python)} -m pip install -U ${PMD3_PIN ? `pymobiledevice3==${PMD3_PIN}` : 'pymobiledevice3'}`;
    checks.push({ key: 'pmd3', label: 'pymobiledevice3', status: 'fail', code: 'PMD3_MISSING', message: 'Chưa có pymobiledevice3 trong Python này.', help: { summary: 'Bấm nút để Devkit tự cài, hoặc chạy lệnh sau trong Terminal/PowerShell (không cần quyền admin):', commands: [command], links: [], restart: 'Cài xong bấm Kiểm tra lại.', install: { target: 'pmd3', label: 'Cài pymobiledevice3', command } } });
  } else if (invocation) {
    checks.push({ key: 'pmd3', label: 'pymobiledevice3', status: 'pass', message: `pymobiledevice3 ${pmd3Version}` });
  } else {
    checks.push({ key: 'pmd3', label: 'pymobiledevice3', status: 'blocked', message: 'Cài Python trước, sau đó cài pymobiledevice3.' });
  }
  return { ready: !!invocation, checks, invocation, interpreter: python && !pmd3Version ? { file: python.file, args: python.args } : null, python: python ? python.version.text : tooOld ? tooOld.version.text : '', pmd3: pmd3Version };
}

const PIP_PACKAGE = () => PMD3_PIN ? `pymobiledevice3==${PMD3_PIN}` : 'pymobiledevice3';
const tail = (text, size = 4000) => String(text || '').slice(-size);

/**
 * Install Python or pymobiledevice3 for the user. The command is rebuilt from a fresh check, never
 * taken from the request, and only runs when the check still reports that piece missing.
 * Returns { code, output } like execute(); `log` receives the live output.
 */
export async function installIosTool(target, settings = {}, { log = () => {}, platform = process.platform, run = execute, find = findOnPath, fileExists = exists, env = commandEnvironment(), known } = {}) {
  if (!['python', 'pmd3'].includes(target)) throw new Error('Không rõ cần cài gì.');
  const deps = { platform, run, find, fileExists, env, known };
  const status = await checkIosTools(settings, deps);
  const check = status.checks.find(item => item.key === target);
  if (check?.status === 'pass') { log(`${check.label} đã có sẵn: ${check.message}\n`); return { code: 0, output: '' }; }
  const options = { onOutput: log, timeout: INSTALL_TIMEOUT };

  if (target === 'python') {
    const installer = await findInstaller(platform, { run, find, fileExists, env });
    if (!installer) throw new Error(pythonInstallHelp(platform).unavailable ?? 'Máy này chưa có trình cài gói nên Devkit không tự cài Python được.');
    const args = platform === 'win32' ? WINGET_ARGS : ['install', 'python'];
    log(`> ${fileName(installer)} ${args.join(' ')}\n`);
    const result = await run(installer, args, options);
    // winget exits non-zero when the package is already installed; the fresh check below is what counts.
    const after = await checkIosTools(settings, deps);
    const python = after.checks.find(item => item.key === 'python');
    log(python.status === 'pass' ? `\n${python.message}. Bước tiếp theo: cài pymobiledevice3.\n` : '\nĐã chạy xong trình cài nhưng Devkit chưa thấy Python. Thoát hẳn Devkit rồi mở lại để nhận PATH mới.\n');
    return { code: python.status === 'pass' ? 0 : result.code || 1, output: result.output };
  }

  if (!status.interpreter) throw new Error('Cần cài Python trước, sau đó mới cài pymobiledevice3.');
  const { file, args } = status.interpreter;
  const pip = extra => run(file, [...args, '-m', 'pip', 'install', '-U', ...extra, PIP_PACKAGE()], options);
  log(`> ${fileName(file)} ${[...args, '-m', 'pip', 'install', '-U', PIP_PACKAGE()].join(' ')}\n`);
  let result = await pip([]);
  if (result.code !== 0 && /No module named pip/i.test(result.output)) {
    log('\nPython này chưa có pip, đang cài pip (ensurepip)…\n');
    await run(file, [...args, '-m', 'ensurepip', '--upgrade', '--user'], options);
    result = await pip([]);
  }
  if (result.code !== 0 && /externally-managed-environment/i.test(tail(result.output))) {
    // Homebrew / system Python refuse global installs (PEP 668); a per-user install leaves them untouched.
    log('\nPython này không cho cài gói chung, thử lại vào thư mục riêng của người dùng (--user)…\n');
    result = await pip(['--user', '--break-system-packages']);
  } else if (result.code !== 0 && /(Permission denied|Access is denied|WinError 5|--user)/i.test(tail(result.output))) {
    log('\nKhông có quyền ghi vào thư mục của Python, thử lại với --user…\n');
    result = await pip(['--user']);
  }
  const after = await checkIosTools(settings, deps);
  const pmd3 = after.checks.find(item => item.key === 'pmd3');
  log(pmd3.status === 'pass' ? `\nĐã cài xong: ${pmd3.message}. Bấm Kiểm tra lại để tìm thiết bị.\n` : '\nChưa cài được pymobiledevice3. Xem log phía trên để biết lý do.\n');
  return { code: pmd3.status === 'pass' ? 0 : result.code || 1, output: result.output };
}
