import { execute, findOnPath, exists } from '../tools.mjs';

// Pin after the hardware PoC (tasks group 1). Until then the install command is unpinned.
export const PYTHON_MIN = [3, 9];
export const PMD3_PIN = '';
const CHECK_TIMEOUT = 15000;

// Split on both separators: a settings path may use either style regardless of the host OS.
const fileName = file => String(file).split(/[\\/]/).pop();
const PYTHON_NAME = /^(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$/i;
export const validToolPath = value => typeof value === 'string' && value.length <= 2048 && !/[\r\n\0]/.test(value);

export function parsePythonVersion(output) {
  const match = /^Python (\d+)\.(\d+)\.(\d+)/m.exec(String(output || ''));
  return match ? { major: +match[1], minor: +match[2], patch: +match[3], text: `${match[1]}.${match[2]}.${match[3]}` } : null;
}
const atLeast = (version, [major, minor]) => version.major > major || (version.major === major && version.minor >= minor);

export function pythonInstallHelp(platform) {
  return platform === 'win32' ? {
    summary: 'Cài Python 3 cho Windows, nhớ tick "Add python.exe to PATH" ở màn hình đầu tiên của bộ cài.',
    commands: ['winget install Python.Python.3.12'],
    links: [{ label: 'Tải Python cho Windows', url: 'https://www.python.org/downloads/windows/' }],
    restart: 'Sau khi cài, thoát hẳn Devkit (cả ở khay hệ thống) rồi mở lại để Devkit nhận PATH mới.'
  } : {
    summary: 'Cài Python 3 cho macOS bằng Homebrew hoặc bộ cài chính thức.',
    commands: ['brew install python'],
    links: [{ label: 'Tải Python cho macOS', url: 'https://www.python.org/downloads/macos/' }],
    restart: 'Sau khi cài, thoát hẳn Devkit rồi mở lại để Devkit nhận PATH mới.'
  };
}

/** The command a user would type for this interpreter; quoted when it is an explicit path. */
function displayCommand(candidate) {
  const file = candidate.display || (/\s/.test(candidate.file) ? `"${candidate.file}"` : candidate.file);
  return [file, ...candidate.args].join(' ');
}

async function pythonCandidates(settings, platform, find) {
  const custom = settings.pmd3Path?.trim();
  if (custom && PYTHON_NAME.test(fileName(custom))) return [{ file: custom, args: /^py(\.exe)?$/i.test(fileName(custom)) ? ['-3'] : [], display: null }];
  const names = platform === 'win32' ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]];
  const result = [];
  for (const [name, args] of names) { const file = await find(name); if (file) result.push({ file, args, display: name }); }
  return result;
}

/**
 * Check what the iOS adapter needs on this computer: Python 3 >= PYTHON_MIN and the
 * pymobiledevice3 package. Detects only; never installs. Runs fresh on every call.
 */
export async function checkIosTools(settings = {}, { platform = process.platform, run = execute, find = findOnPath, fileExists = exists } = {}) {
  const help = pythonInstallHelp(platform);
  const checks = [];
  const custom = settings.pmd3Path?.trim();
  let python = null, tooOld = null;
  for (const candidate of await pythonCandidates(settings, platform, find)) {
    let result;
    try { result = await run(candidate.file, [...candidate.args, '--version'], { timeout: CHECK_TIMEOUT }); } catch { continue; }
    // The Windows Store alias exits with an error and prints no version: treated as missing.
    const version = result.code === 0 ? parsePythonVersion(result.output) : null;
    if (!version || version.major !== 3) continue;
    if (!atLeast(version, PYTHON_MIN)) { tooOld ||= { ...candidate, version }; continue; }
    python = { ...candidate, version }; break;
  }

  let invocation = null, pmd3Version = '';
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
      checks.push({ key: 'python', label: 'Python 3', status: 'fail', code: 'PYTHON_TOO_OLD', message: `Python ${tooOld.version.text} quá cũ. Cần Python ${PYTHON_MIN.join('.')} trở lên.`, help });
    } else {
      checks.push({ key: 'python', label: 'Python 3', status: 'fail', code: 'PYTHON_MISSING', message: custom ? `Không chạy được Python hoặc pymobiledevice3 tại đường dẫn trong Cài đặt: ${custom}` : 'Chưa có Python trên máy tính này. Đo iOS cần Python 3 và pymobiledevice3.', help });
    }
  }

  if (python && !pmd3Version) {
    const command = `${displayCommand(python)} -m pip install -U ${PMD3_PIN ? `pymobiledevice3==${PMD3_PIN}` : 'pymobiledevice3'}`;
    checks.push({ key: 'pmd3', label: 'pymobiledevice3', status: 'fail', code: 'PMD3_MISSING', message: 'Chưa có pymobiledevice3 trong Python này.', help: { summary: 'Chạy lệnh sau trong Terminal/PowerShell (không cần quyền admin):', commands: [command], links: [], restart: 'Cài xong bấm Kiểm tra lại.' } });
  } else if (invocation) {
    checks.push({ key: 'pmd3', label: 'pymobiledevice3', status: 'pass', message: `pymobiledevice3 ${pmd3Version}` });
  } else {
    checks.push({ key: 'pmd3', label: 'pymobiledevice3', status: 'blocked', message: 'Cài Python trước, sau đó cài pymobiledevice3.' });
  }
  return { ready: !!invocation, checks, invocation, python: python ? python.version.text : tooOld ? tooOld.version.text : '', pmd3: pmd3Version };
}
