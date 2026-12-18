// Update checks against GitHub Releases. Pure helpers are exported for tests;
// network access is injected so the main process can use Electron's net.fetch
// (honours system proxy settings).
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const REPOSITORY = 'DucnvInwave/dev-support';
const LATEST_URL = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${REPOSITORY}/releases/download/`;
const ASSET_NAME = /^Devkit-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?-(?:Windows-x64-Setup\.exe|macOS-(?:arm64|x64)\.(?:dmg|zip))$/;
const MAX_ASSET_BYTES = 1024 ** 3;

function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value ?? '').trim());
  return match ? { parts: match.slice(1, 4).map(Number), pre: match[4] || '' } : null;
}
// Semantic-version comparison; a pre-release sorts before its final release.
function compareVersions(a, b) {
  const left = parseVersion(a), right = parseVersion(b);
  if (!left || !right) throw new Error(`Phiên bản không hợp lệ: ${!left ? a : b}`);
  for (let index = 0; index < 3; index++) if (left.parts[index] !== right.parts[index]) return left.parts[index] > right.parts[index] ? 1 : -1;
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  return left.pre.localeCompare(right.pre, 'en', { numeric: true }) > 0 ? 1 : -1;
}

function pickAsset(assets = [], platform = process.platform, arch = process.arch) {
  const valid = assets.filter(asset => ASSET_NAME.test(asset?.name || '') && String(asset.browser_download_url || '').startsWith(DOWNLOAD_PREFIX) && asset.size > 0 && asset.size <= MAX_ASSET_BYTES);
  if (platform === 'win32') return valid.find(asset => asset.name.endsWith('-Windows-x64-Setup.exe')) || null;
  if (platform === 'darwin') {
    const macArch = arch === 'arm64' ? 'arm64' : 'x64';
    // ZIP first: it can be swapped in place (ditto keeps the ad-hoc signature); DMG stays for manual installs.
    return valid.find(asset => asset.name.endsWith(`-macOS-${macArch}.zip`)) || valid.find(asset => asset.name.endsWith(`-macOS-${macArch}.dmg`)) || null;
  }
  return null;
}
function assetChecksum(asset, assets = []) {
  const digest = /^sha256:([a-f0-9]{64})$/i.exec(asset?.digest || '');
  if (digest) return { sha256: digest[1].toLowerCase() };
  const sidecar = assets.find(item => item?.name === `${asset?.name}.sha256` && String(item.browser_download_url || '').startsWith(DOWNLOAD_PREFIX));
  return sidecar ? { sidecarUrl: sidecar.browser_download_url } : {};
}

function summarizeRelease(release, { current, platform = process.platform, arch = process.arch }) {
  if (!release || release.draft || release.prerelease || !parseVersion(release.tag_name)) throw new Error('GitHub không trả về bản phát hành hợp lệ.');
  const latest = release.tag_name.replace(/^v/, '');
  const asset = pickAsset(release.assets, platform, arch);
  const checksum = asset ? assetChecksum(asset, release.assets) : {};
  return {
    current, latest, available: compareVersions(latest, current) > 0,
    name: release.name || `v${latest}`,
    notes: String(release.body || '').slice(0, 4000),
    publishedAt: release.published_at || null,
    pageUrl: String(release.html_url || '').startsWith(`https://github.com/${REPOSITORY}/`) ? release.html_url : `https://github.com/${REPOSITORY}/releases`,
    asset: asset ? { name: asset.name, size: asset.size, url: asset.browser_download_url, ...checksum } : null,
    // 'swap' = macOS zip with a published checksum: Devkit can replace itself and relaunch.
    installKind: !asset ? 'page' : asset.name.endsWith('.exe') ? 'installer' : asset.name.endsWith('.dmg') ? 'dmg' : (checksum.sha256 || checksum.sidecarUrl) ? 'swap' : 'archive'
  };
}

async function fetchLatestRelease({ fetch, current, platform, arch }) {
  const response = await fetch(LATEST_URL, { headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': `Devkit/${current}` }, signal: AbortSignal.timeout(15000) });
  if (response.status === 404) throw new Error('Chưa có bản phát hành nào trên GitHub.');
  if (response.status === 403 || response.status === 429) throw new Error('GitHub tạm giới hạn số lần kiểm tra. Thử lại sau ít phút.');
  if (!response.ok) throw new Error(`Không kiểm tra được cập nhật (GitHub trả về ${response.status}).`);
  return summarizeRelease(await response.json(), { current, platform, arch });
}

async function downloadAsset(asset, directory, { fetch, onProgress = () => {} }) {
  if (!asset || !ASSET_NAME.test(asset.name) || !String(asset.url).startsWith(DOWNLOAD_PREFIX)) throw new Error('File cập nhật không hợp lệ.');
  let expected = asset.sha256;
  if (!expected && asset.sidecarUrl) {
    const text = await fetch(asset.sidecarUrl, { signal: AbortSignal.timeout(15000) }).then(response => response.ok ? response.text() : '').catch(() => '');
    expected = /^[a-f0-9]{64}\b/i.exec(text.trim())?.[0].toLowerCase();
  }
  fs.mkdirSync(directory, { recursive: true });
  const target = path.join(directory, asset.name), partial = `${target}.part`;
  const response = await fetch(asset.url, { signal: AbortSignal.timeout(30 * 60 * 1000) });
  if (!response.ok || !response.body) throw new Error(`Không tải được file cập nhật (${response.status}).`);
  const total = Number(response.headers.get('content-length')) || asset.size;
  const hash = createHash('sha256'), file = fs.createWriteStream(partial);
  let received = 0;
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (received > MAX_ASSET_BYTES) throw new Error('File cập nhật vượt quá giới hạn.');
      hash.update(value);
      if (!file.write(value)) await new Promise(resolve => file.once('drain', resolve));
      onProgress({ received, total });
    }
    await new Promise((resolve, reject) => file.end(error => error ? reject(error) : resolve()));
    if (received !== asset.size) throw new Error('File tải về không đủ dung lượng. Hãy thử lại.');
    const actual = hash.digest('hex');
    if (expected && actual !== expected) throw new Error('Mã kiểm tra SHA-256 không khớp, file cập nhật có thể bị hỏng. Đã hủy cài đặt.');
    fs.rmSync(target, { force: true }); fs.renameSync(partial, target);
    return { file: target, sha256: actual, verified: !!expected };
  } catch (error) {
    file.destroy(); fs.rmSync(partial, { force: true });
    throw error;
  }
}

// Removes installers that are no longer useful so the download folder does not grow by
// ~100 MB per release: unfinished .part files, versions already installed (<= current),
// and any version other than `keep` (the one about to be downloaded).
function cleanupDownloads(directory, { current, keep } = {}) {
  let names;
  try { names = fs.readdirSync(directory); } catch { return []; }
  const removed = [];
  for (const name of names) {
    const base = name.endsWith('.part') ? name.slice(0, -5) : name;
    if (!ASSET_NAME.test(base)) continue; // never touch files the updater did not create
    const version = /^Devkit-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-/.exec(base)[1];
    const stale = name.endsWith('.part')
      || (current && compareVersions(version, current) <= 0)
      || (keep && base !== keep);
    if (!stale) continue;
    try { fs.rmSync(path.join(directory, name), { force: true }); removed.push(name); } catch { /* in use; retry next time */ }
  }
  return removed;
}

/**
 * Keep a log file small: once it grows past maxBytes, keep only the newest keepBytes
 * (cut at a line boundary). Used for swap.log, which gains a few lines per macOS update.
 */
function trimLog(file, { maxBytes = 256 * 1024, keepBytes = 64 * 1024 } = {}) {
  let size;
  try { size = fs.statSync(file).size; } catch { return false; }
  if (size <= maxBytes) return false;
  try {
    const buffer = Buffer.alloc(Math.min(keepBytes, size));
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length); } finally { fs.closeSync(fd); }
    const text = buffer.toString('utf8'), newline = text.indexOf('\n');
    fs.writeFileSync(file, newline >= 0 ? text.slice(newline + 1) : '');
    return true;
  } catch { return false; }
}

// ---- macOS in-place update -------------------------------------------------------------
// The swap runs after Devkit quits, from a script written to the update temp folder (files
// inside app.asar cannot be executed). install.sh embeds the very same function between the
// same markers; test/updater-mac.test.mjs keeps the two copies identical.
const MAC_SWAP_FUNCTION = "# >>> devkit-swap\n# devkit_swap PID APP ZIP VERSION ARCH RESULT_FILE LOG_FILE OPEN\n# Replaces APP (…/Devkit.app) with the Devkit.app inside ZIP after PID exits.\n# Always leaves a runnable app behind: the old bundle is restored on any failure.\ndevkit_swap() {\n  ds_pid=\"$1\"; ds_app=\"$2\"; ds_zip=\"$3\"; ds_version=\"$4\"; ds_arch=\"$5\"; ds_result=\"$6\"; ds_log=\"$7\"; ds_open=\"$8\"\n  ds_parent=$(dirname \"$ds_app\"); ds_name=$(basename \"$ds_app\" .app)\n  ds_stage=\"\"; ds_old=\"\"\n  ds_say() { printf '%s %s\\n' \"$(date '+%Y-%m-%dT%H:%M:%S')\" \"$*\" >> \"$ds_log\" 2>/dev/null || true; }\n  ds_report() {\n    [ -n \"$ds_result\" ] || return 0\n    printf '{\"ok\":%s,\"version\":\"%s\",\"reason\":\"%s\",\"at\":\"%s\"}\\n' \"$1\" \"$ds_version\" \"$2\" \"$(date -u '+%Y-%m-%dT%H:%M:%SZ')\" > \"$ds_result.tmp\" 2>/dev/null && mv -f \"$ds_result.tmp\" \"$ds_result\" 2>/dev/null\n    return 0\n  }\n  ds_launch() { if [ \"$ds_open\" = 1 ] && [ -d \"$ds_app\" ]; then /usr/bin/open \"$ds_app\" >/dev/null 2>&1 || true; fi; }\n  ds_fail() {\n    ds_say \"FAIL $1${2:+: $2}\"\n    if [ -n \"$ds_old\" ] && [ -d \"$ds_old\" ] && [ ! -e \"$ds_app\" ]; then mv \"$ds_old\" \"$ds_app\" 2>/dev/null && ds_say \"restored previous app\"; fi\n    if [ -n \"$ds_stage\" ]; then rm -rf \"$ds_stage\"; fi\n    ds_report false \"$1\"; ds_launch\n    return 1\n  }\n\n  ds_say \"swap $ds_app -> $ds_version ($ds_arch)\"\n  if [ \"$ds_pid\" != 0 ]; then\n    ds_wait=0\n    while kill -0 \"$ds_pid\" 2>/dev/null; do\n      ds_wait=$((ds_wait + 1))\n      if [ \"$ds_wait\" -ge 120 ]; then ds_fail WAIT_TIMEOUT; return 1; fi\n      sleep 0.5\n    done\n  fi\n\n  # Leftovers from an interrupted run: put a missing app back, then clear temp folders.\n  if [ ! -e \"$ds_app\" ]; then\n    for ds_dir in \"$ds_parent/.$ds_name-old-\"*; do\n      if [ -d \"$ds_dir\" ]; then mv \"$ds_dir\" \"$ds_app\" && ds_say \"recovered $ds_dir\"; break; fi\n    done\n  fi\n  for ds_dir in \"$ds_parent/.$ds_name-old-\"* \"$ds_parent/.$ds_name-update-\"*; do\n    if [ -d \"$ds_dir\" ]; then rm -rf \"$ds_dir\"; fi\n  done\n\n  # Stage next to the target so the final move is a rename on the same volume.\n  ds_stage=$(mktemp -d \"$ds_parent/.$ds_name-update-XXXXXX\" 2>/dev/null) || { ds_stage=\"\"; ds_fail NOT_WRITABLE; return 1; }\n  /usr/bin/ditto -x -k \"$ds_zip\" \"$ds_stage\" 2>>\"$ds_log\" || { ds_fail EXTRACT_FAILED; return 1; }\n  ds_new=\"$ds_stage/$ds_name.app\"\n  if [ ! -d \"$ds_new\" ]; then ds_fail BAD_ARCHIVE; return 1; fi\n\n  ds_plist=\"$ds_new/Contents/Info.plist\"\n  ds_got=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' \"$ds_plist\" 2>/dev/null || true)\n  if [ \"$ds_got\" != \"$ds_version\" ]; then ds_fail VERSION_MISMATCH \"$ds_got\"; return 1; fi\n  ds_exe=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' \"$ds_plist\" 2>/dev/null || true)\n  ds_lipo=x86_64; if [ \"$ds_arch\" = arm64 ]; then ds_lipo=arm64; fi\n  ds_archs=$(/usr/bin/lipo -archs \"$ds_new/Contents/MacOS/$ds_exe\" 2>/dev/null || true)\n  case \" $ds_archs \" in *\" $ds_lipo \"*) ;; *) ds_fail ARCH_MISMATCH \"$ds_archs\"; return 1 ;; esac\n  /usr/bin/codesign --verify --deep --strict \"$ds_new\" 2>>\"$ds_log\" || { ds_fail SIGNATURE_INVALID; return 1; }\n  # Only the bundle being installed loses the quarantine flag.\n  /usr/bin/xattr -dr com.apple.quarantine \"$ds_new\" 2>/dev/null || true\n\n  if [ -e \"$ds_app\" ]; then\n    ds_old=\"$ds_parent/.$ds_name-old-$$\"\n    if ! mv \"$ds_app\" \"$ds_old\" 2>\"$ds_stage/mv.err\"; then\n      ds_err=$(cat \"$ds_stage/mv.err\" 2>/dev/null || true); ds_old=\"\"\n      case \"$ds_err\" in *\"not permitted\"*) ds_fail APP_MANAGEMENT \"$ds_err\" ;; *) ds_fail NOT_WRITABLE \"$ds_err\" ;; esac\n      return 1\n    fi\n  fi\n  if ! mv \"$ds_new\" \"$ds_app\" 2>>\"$ds_log\"; then ds_fail MOVE_FAILED; return 1; fi\n\n  rm -rf \"$ds_stage\"\n  if [ -n \"$ds_old\" ]; then rm -rf \"$ds_old\"; fi\n  ds_say \"OK $ds_version\"\n  ds_report true OK; ds_launch\n  return 0\n}\n# <<< devkit-swap\n";
const macSwapScript = () => '#!/bin/sh\n# Generated by Devkit updater. Replaces Devkit.app after Devkit quits, then relaunches it.\nset -u\n' + MAC_SWAP_FUNCTION + 'devkit_swap "$@"\n';

const MANUAL_REASONS = {
  DEV_BUILD: 'Devkit đang chạy từ mã nguồn, không phải app đã cài.',
  NOT_BUNDLE: 'Không xác định được Devkit.app đang chạy.',
  TRANSLOCATED: 'macOS đang chạy Devkit từ vị trí tạm (App Translocation) vì app được mở ngay tại thư mục tải về. Hãy chuyển Devkit.app vào Applications hoặc cài bằng lệnh cài.',
  DMG_VOLUME: 'Devkit đang chạy trực tiếp từ file DMG. Hãy kéo Devkit vào Applications hoặc cài bằng lệnh cài.',
  NOT_WRITABLE: 'Tài khoản hiện tại không có quyền ghi vào thư mục chứa Devkit.app.',
  NO_CHECKSUM: 'Bản phát hành không có mã SHA-256 nên Devkit không tự thay app.'
};

/** Decide whether this Mac install can be swapped in place, or must fall back to the manual flow. */
function planMacInstall({ exePath, packaged = true, isWritable = () => false, isReadOnlyVolume = () => false, hasChecksum = false }) {
  const manual = reason => ({ mode: 'manual', reason, message: MANUAL_REASONS[reason] });
  if (!packaged) return manual('DEV_BUILD');
  const match = /^(\/.+?\.app)\/Contents\/MacOS\/[^/]+$/.exec(String(exePath || ''));
  if (!match) return manual('NOT_BUNDLE');
  const appPath = match[1], parent = path.posix.dirname(appPath);
  if (/\/AppTranslocation\//.test(appPath)) return manual('TRANSLOCATED');
  if (appPath.startsWith('/Volumes/') && isReadOnlyVolume(appPath)) return manual('DMG_VOLUME');
  if (!isWritable(parent) || !isWritable(appPath)) return manual('NOT_WRITABLE');
  if (!hasChecksum) return manual('NO_CHECKSUM');
  return { mode: 'swap', appPath, parent };
}

/** argv for the swap script; values are passed as separate arguments, never through a shell string. */
function macSwapArgs({ scriptPath, pid, appPath, zipPath, version, arch, resultFile, logFile, open = true }) {
  if (!parseVersion(version)) throw new Error('Phiên bản cập nhật không hợp lệ.');
  if (!['arm64', 'x64'].includes(arch)) throw new Error('Kiến trúc máy không hợp lệ.');
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('PID không hợp lệ.');
  for (const value of [scriptPath, appPath, zipPath, resultFile, logFile]) {
    if (typeof value !== 'string' || !value.startsWith('/') || /[\0\n]/.test(value)) throw new Error('Đường dẫn cập nhật không hợp lệ.');
  }
  return ['/bin/sh', [scriptPath, String(pid), appPath, zipPath, String(version).replace(/^v/, ''), arch, resultFile, logFile, open ? '1' : '0']];
}

const RESULT_REASONS = {
  WAIT_TIMEOUT: 'Devkit cũ không thoát kịp nên chưa thay bản mới.',
  NOT_WRITABLE: 'Không có quyền ghi vào thư mục chứa Devkit.app.',
  APP_MANAGEMENT: 'macOS chặn Devkit sửa ứng dụng. Mở System Settings → Privacy & Security → App Management, bật Devkit rồi cập nhật lại, hoặc cài bằng lệnh cài trong README.',
  EXTRACT_FAILED: 'Không giải nén được file cập nhật (có thể thiếu dung lượng đĩa).',
  BAD_ARCHIVE: 'File cập nhật không chứa Devkit.app.',
  VERSION_MISMATCH: 'File cập nhật không đúng phiên bản mong đợi.',
  ARCH_MISMATCH: 'File cập nhật không đúng loại chip của máy.',
  SIGNATURE_INVALID: 'Chữ ký của bản cập nhật không hợp lệ.',
  MOVE_FAILED: 'Không đặt được bản mới vào vị trí cài đặt.'
};

/** Read the result the swap script left for the next launch, then delete it. */
function readUpdateResult(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  try { fs.rmSync(file, { force: true }); } catch {}
  try {
    const data = JSON.parse(text);
    if (typeof data?.ok !== 'boolean') return null;
    const reason = typeof data.reason === 'string' ? data.reason.slice(0, 40) : '';
    return { ok: data.ok, version: parseVersion(data.version) ? String(data.version) : '', reason, message: data.ok ? '' : RESULT_REASONS[reason] || 'Cập nhật không thành công.' };
  } catch { return null; }
}

module.exports = {
  REPOSITORY, LATEST_URL, parseVersion, compareVersions, pickAsset, summarizeRelease, fetchLatestRelease, downloadAsset, cleanupDownloads,
  MAC_SWAP_FUNCTION, macSwapScript, planMacInstall, macSwapArgs, readUpdateResult, trimLog, MANUAL_REASONS, RESULT_REASONS
};
